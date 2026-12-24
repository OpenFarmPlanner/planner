"""Tests for MCP OAuth 2.1 metadata, registration, PKCE consent, rotation, and revocation (#952)."""

from __future__ import annotations

import base64
import hashlib
import json
import socket
import ssl
import threading
import time
from contextlib import ExitStack
from datetime import timedelta
from unittest import mock
from urllib.parse import parse_qs, urlencode, urlsplit

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from config.rate_limit_headers import ReportingScopedRateThrottle
from farm.mcp import client_metadata
from farm.mcp.oauth import OAuthError
from farm.mcp.oauth_views import McpOAuthTokenView
from farm.models import (
    MCP_OAUTH_ACCESS_TOKEN_PREFIX,
    MCP_OAUTH_REFRESH_TOKEN_PREFIX,
    McpOAuthAccessToken,
    McpOAuthAuthorizationCode,
    McpOAuthClient,
    McpOAuthGrant,
    McpOAuthGrantProject,
    McpOAuthRefreshToken,
    Project,
    ProjectApiToken,
    ProjectMembership,
)

User = get_user_model()


def _pkce_pair(verifier: str = 'a' * 64) -> tuple[str, str]:
    digest = hashlib.sha256(verifier.encode('ascii')).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b'=').decode('ascii')
    return verifier, challenge


class McpOAuthTestBase(APITestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='mcp-grower',
            email='mcp-grower@example.com',
            password='pw',
            is_active=True,
        )
        self.other_user = User.objects.create_user(
            username='mcp-outsider',
            email='mcp-outsider@example.com',
            password='pw',
            is_active=True,
        )
        self.project = Project.objects.create(name='Market Garden', slug='market-garden')
        self.other_project = Project.objects.create(name='Other Farm', slug='other-farm')
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        ProjectMembership.objects.create(
            user=self.other_user, project=self.other_project, role='admin',
        )
        self.redirect_uri = 'https://claude.ai/api/mcp/auth_callback'
        self.resource_uri = 'http://testserver/api/mcp'

    def register_client(self, *, redirect_uris: list[str] | None = None, name: str = 'Claude'):
        response = self.client.post(
            '/api/mcp/oauth/register/',
            {
                'client_name': name,
                'redirect_uris': redirect_uris or [self.redirect_uri],
                'client_uri': 'https://claude.ai',
                'token_endpoint_auth_method': 'none',
            },
            format='json',
        )
        return response

    def _post_form(self, path: str, data: dict):
        return self.client.post(
            path,
            data=urlencode(data),
            content_type='application/x-www-form-urlencoded',
        )

    def complete_oauth_flow(
        self,
        *,
        scope: str = 'write',
        requested_scope: str = 'read write',
        verifier: str = 'v' * 64,
        state: str = 'state-123',
        user=None,
        project=None,
    ) -> dict:
        reg = self.register_client()
        self.assertEqual(reg.status_code, 201, reg.data)
        client_id = reg.data['client_id']
        _v, challenge = _pkce_pair(verifier)

        session_client = APIClient()
        session_client.force_authenticate(user=user or self.user)
        decision = session_client.post(
            '/api/mcp/oauth/authorize/decision/',
            {
                'client_id': client_id,
                'redirect_uri': self.redirect_uri,
                'response_type': 'code',
                'code_challenge': challenge,
                'code_challenge_method': 'S256',
                'scope': requested_scope,
                'state': state,
                'resource': self.resource_uri,
                'decision': 'approve',
                'project_id': (project or self.project).id,
                'granted_scope': scope,
            },
            format='json',
        )
        self.assertEqual(decision.status_code, 200, decision.data)
        query = parse_qs(urlsplit(decision.data['redirect_url']).query)
        code = query['code'][0]

        token_resp = self._post_form(
            '/api/mcp/oauth/token/',
            {
                'grant_type': 'authorization_code',
                'client_id': client_id,
                'code': code,
                'redirect_uri': self.redirect_uri,
                'code_verifier': verifier,
                'resource': self.resource_uri,
            },
        )
        self.assertEqual(token_resp.status_code, 200, token_resp.data)
        return {
            'client_id': client_id,
            'code': code,
            'verifier': verifier,
            'access_token': token_resp.data['access_token'],
            'refresh_token': token_resp.data['refresh_token'],
            'scope': token_resp.data['scope'],
        }


class McpOAuthMetadataTests(McpOAuthTestBase):
    def test_protected_resource_and_auth_server_metadata_endpoints(self) -> None:
        for url in (
            '/api/mcp/.well-known/oauth-protected-resource',
            '/.well-known/oauth-protected-resource',
            '/.well-known/oauth-protected-resource/api/mcp',
        ):
            response = self.client.get(url)
            self.assertEqual(response.status_code, 200, url)
            self.assertEqual(response.data['resource'], 'http://testserver/api/mcp')
            self.assertEqual(
                response.data['authorization_servers'], ['http://testserver/api/mcp'],
            )
            self.assertEqual(response.data['scopes_supported'], ['read', 'write', 'delete'])

        for url in (
            '/api/mcp/.well-known/oauth-authorization-server',
            '/api/mcp/.well-known/openid-configuration',
            '/.well-known/oauth-authorization-server',
            '/.well-known/oauth-authorization-server/api/mcp',
        ):
            response = self.client.get(url)
            self.assertEqual(response.status_code, 200, url)
            self.assertEqual(response.data['issuer'], 'http://testserver/api/mcp')
            self.assertEqual(response.data['code_challenge_methods_supported'], ['S256'])
            self.assertEqual(response.data['token_endpoint_auth_methods_supported'], ['none'])
            self.assertIs(response.data['client_id_metadata_document_supported'], True)
            self.assertIn('/api/mcp/oauth/authorize/', response.data['authorization_endpoint'])
            self.assertIn('/api/mcp/oauth/token/', response.data['token_endpoint'])
            self.assertIn('/api/mcp/oauth/register/', response.data['registration_endpoint'])

    def test_unauthenticated_mcp_request_returns_401_with_rfc9728_header(self) -> None:
        for path in ('/api/mcp/', '/api/mcp'):
            response = self.client.post(
                path, {'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}, format='json',
            )
            self.assertEqual(response.status_code, 401, path)
            www_auth = response['WWW-Authenticate']
            self.assertIn(
                'resource_metadata="http://testserver/api/mcp/.well-known/oauth-protected-resource"',
                www_auth,
            )


class McpOAuthRegistrationAndAuthorizeTests(McpOAuthTestBase):
    def test_dynamic_registration_accepts_https_and_loopback_http(self) -> None:
        response = self.register_client(
            redirect_uris=[
                'https://chatgpt.com/connector_platform_oauth_redirect',
                'http://127.0.0.1:6274/oauth/callback',
                'http://localhost:8080/callback',
            ],
        )
        self.assertEqual(response.status_code, 201)
        self.assertTrue(response.data['client_id'].startswith('ofp_mcp_cli_'))
        self.assertEqual(len(response.data['redirect_uris']), 3)

    def test_dynamic_registration_rejects_unsafe_redirect_uris_and_auth_methods(self) -> None:
        bad_payloads = [
            {'client_name': 'Bad', 'redirect_uris': ['http://evil.example/cb']},
            {'client_name': 'Bad', 'redirect_uris': ['javascript:alert(1)']},
            {'client_name': 'Bad', 'redirect_uris': ['https://ok.example/cb#frag']},
            {'client_name': 'Bad', 'redirect_uris': ['https://user:pass@ok.example/cb']},
            {
                'client_name': 'Bad',
                'redirect_uris': ['https://ok.example/cb'],
                'token_endpoint_auth_method': 'client_secret_post',
            },
            {'client_name': '', 'redirect_uris': ['https://ok.example/cb']},
            {'client_name': 'Bad', 'redirect_uris': []},
        ]
        for payload in bad_payloads:
            with self.subTest(payload=payload):
                response = self.client.post('/api/mcp/oauth/register/', payload, format='json')
                self.assertEqual(response.status_code, 400)
        self.assertFalse(McpOAuthClient.objects.exists())

    def test_registration_rejects_malformed_ipv6_urls_without_server_error(self) -> None:
        bad_redirect = self.register_client(redirect_uris=['https://[abc/callback'])
        self.assertEqual(bad_redirect.status_code, 400)
        self.assertEqual(bad_redirect.data['error'], 'invalid_redirect_uri')

        bad_client_uri = self.client.post(
            '/api/mcp/oauth/register/',
            {
                'client_name': 'Claude',
                'redirect_uris': [self.redirect_uri],
                'client_uri': 'https://[abc',
            },
            format='json',
        )
        self.assertEqual(bad_client_uri.status_code, 400)
        self.assertEqual(bad_client_uri.data['error'], 'invalid_client_metadata')

    def test_authorize_validates_client_redirect_and_pkce_s256_before_redirecting(self) -> None:
        client_id = self.register_client().data['client_id']
        _v, challenge = _pkce_pair()

        # Unregistered redirect URI must NEVER produce a 302 open redirect.
        bad_redirect = self.client.get(
            '/api/mcp/oauth/authorize/',
            {
                'client_id': client_id,
                'redirect_uri': 'https://evil.example/steal',
                'response_type': 'code',
                'code_challenge': challenge,
                'code_challenge_method': 'S256',
            },
        )
        self.assertEqual(bad_redirect.status_code, 400)
        self.assertEqual(bad_redirect.data['error'], 'invalid_redirect_uri')

        # PKCE plain is forbidden in OAuth 2.1.
        plain_pkce = self.client.get(
            '/api/mcp/oauth/authorize/',
            {
                'client_id': client_id,
                'redirect_uri': self.redirect_uri,
                'response_type': 'code',
                'code_challenge': challenge,
                'code_challenge_method': 'plain',
            },
        )
        self.assertEqual(plain_pkce.status_code, 400)

        # Mismatched resource is refused.
        bad_resource = self.client.get(
            '/api/mcp/oauth/authorize/',
            {
                'client_id': client_id,
                'redirect_uri': self.redirect_uri,
                'response_type': 'code',
                'code_challenge': challenge,
                'code_challenge_method': 'S256',
                'resource': 'https://other.example/api/mcp',
            },
        )
        self.assertEqual(bad_resource.status_code, 400)
        self.assertEqual(bad_resource.data['error'], 'invalid_target')

        # Valid request redirects to the frontend consent page.
        valid = self.client.get(
            '/api/mcp/oauth/authorize/',
            {
                'client_id': client_id,
                'redirect_uri': self.redirect_uri,
                'response_type': 'code',
                'code_challenge': challenge,
                'code_challenge_method': 'S256',
                'scope': 'read write',
                'state': 'xyz',
            },
        )
        self.assertEqual(valid.status_code, 302)
        self.assertTrue(valid['Location'].startswith('/app/mcp/authorize?'))

    def test_consent_denial_and_cross_project_refusal(self) -> None:
        client_id = self.register_client().data['client_id']
        _v, challenge = _pkce_pair()
        session = APIClient()
        session.force_authenticate(user=self.user)

        base = {
            'client_id': client_id,
            'redirect_uri': self.redirect_uri,
            'response_type': 'code',
            'code_challenge': challenge,
            'code_challenge_method': 'S256',
            'scope': 'read',
            'state': 'deny-me',
            'resource': self.resource_uri,
        }
        denied = session.post(
            '/api/mcp/oauth/authorize/decision/', {**base, 'decision': 'deny'}, format='json',
        )
        self.assertEqual(denied.status_code, 200)
        query = parse_qs(urlsplit(denied.data['redirect_url']).query)
        self.assertEqual(query['error'], ['access_denied'])
        self.assertEqual(query['state'], ['deny-me'])

        # Cannot approve for a project the user does not belong to.
        foreign = session.post(
            '/api/mcp/oauth/authorize/decision/',
            {**base, 'decision': 'approve', 'project_id': self.other_project.id, 'scope': 'read'},
            format='json',
        )
        self.assertEqual(foreign.status_code, 400)
        self.assertEqual(foreign.data['error'], 'access_denied')

        # Cannot widen scope beyond requested scope.
        widened = session.post(
            '/api/mcp/oauth/authorize/decision/',
            {
                **base,
                'decision': 'approve',
                'project_id': self.project.id,
                'granted_scope': 'delete',
            },
            format='json',
        )
        self.assertEqual(widened.status_code, 400)
        self.assertEqual(widened.data['error'], 'invalid_scope')

    def test_retired_agent_login_session_cannot_reach_the_consent_screen(self) -> None:
        # Sessions of the removed browser agent login (#1191) are flushed before
        # authentication whatever the marker's value, so they never consent.
        client_id = self.register_client().data['client_id']
        _v, challenge = _pkce_pair()
        params = {
            'client_id': client_id,
            'redirect_uri': self.redirect_uri,
            'response_type': 'code',
            'code_challenge': challenge,
            'code_challenge_method': 'S256',
            'scope': 'read write',
            'state': 'agent',
            'resource': self.resource_uri,
        }
        decision = {
            **params, 'decision': 'approve', 'project_id': self.project.id,
            'granted_scope': 'write',
        }
        marker_sets = (
            {'agent_mode': True, 'agent_project_id': self.project.id},
            {'agent_mode': False},
            {'agent_mode': 0, 'agent_project_id': 0},
            {'agent_project_id': None},
            {'agent_mode': ''},
        )
        for markers in marker_sets:
            for endpoint in ('context', 'decision'):
                with self.subTest(markers=markers, endpoint=endpoint):
                    session = APIClient()
                    session.force_login(self.user)
                    store = session.session
                    store.update(markers)
                    store.save()

                    if endpoint == 'context':
                        response = session.get(
                            f'/api/mcp/oauth/authorize/context/?{urlencode(params)}',
                        )
                    else:
                        response = session.post(
                            '/api/mcp/oauth/authorize/decision/', decision, format='json',
                        )

                    self.assertIn(response.status_code, {401, 403})
        self.assertFalse(McpOAuthGrant.objects.filter(user=self.user).exists())

        ordinary = APIClient()
        ordinary.force_login(self.user)
        self.assertEqual(
            ordinary.get(f'/api/mcp/oauth/authorize/context/?{urlencode(params)}').status_code,
            200,
        )


class McpOAuthTokenLifecycleAndSecurityTests(McpOAuthTestBase):
    def test_tokens_are_hashed_at_rest_and_never_stored_plaintext(self) -> None:
        flow = self.complete_oauth_flow()
        access_raw = flow['access_token']
        refresh_raw = flow['refresh_token']
        code_raw = flow['code']

        self.assertTrue(access_raw.startswith(MCP_OAUTH_ACCESS_TOKEN_PREFIX))
        self.assertTrue(refresh_raw.startswith(MCP_OAUTH_REFRESH_TOKEN_PREFIX))

        for queryset, secret in (
            (McpOAuthAccessToken.objects.values(), access_raw),
            (McpOAuthRefreshToken.objects.values(), refresh_raw),
            (McpOAuthAuthorizationCode.objects.values(), code_raw),
        ):
            self.assertNotIn(secret, str(list(queryset)))

    def test_code_replay_revokes_the_entire_grant_and_pkce_mismatch_is_rejected(self) -> None:
        reg = self.register_client()
        client_id = reg.data['client_id']
        verifier, challenge = _pkce_pair('w' * 64)

        session = APIClient()
        session.force_authenticate(user=self.user)
        decision = session.post(
            '/api/mcp/oauth/authorize/decision/',
            {
                'client_id': client_id,
                'redirect_uri': self.redirect_uri,
                'response_type': 'code',
                'code_challenge': challenge,
                'code_challenge_method': 'S256',
                'scope': 'read',
                'resource': self.resource_uri,
                'decision': 'approve',
                'project_id': self.project.id,
            },
            format='json',
        )
        code = parse_qs(urlsplit(decision.data['redirect_url']).query)['code'][0]

        # Wrong PKCE verifier fails without issuing a token.
        bad_pkce = self._post_form(
            '/api/mcp/oauth/token/',
            {
                'grant_type': 'authorization_code',
                'client_id': client_id,
                'code': code,
                'redirect_uri': self.redirect_uri,
                'code_verifier': 'x' * 64,
                'resource': self.resource_uri,
            },
        )
        self.assertEqual(bad_pkce.status_code, 400)

        # Correct verifier succeeds once.
        first = self._post_form(
            '/api/mcp/oauth/token/',
            {
                'grant_type': 'authorization_code',
                'client_id': client_id,
                'code': code,
                'redirect_uri': self.redirect_uri,
                'code_verifier': verifier,
                'resource': self.resource_uri,
            },
        )
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first['Cache-Control'], 'no-store')
        access_token = first.data['access_token']

        # Replaying the single-use code fails AND revokes the issued access token.
        replay = self._post_form(
            '/api/mcp/oauth/token/',
            {
                'grant_type': 'authorization_code',
                'client_id': client_id,
                'code': code,
                'redirect_uri': self.redirect_uri,
                'code_verifier': verifier,
                'resource': self.resource_uri,
            },
        )
        self.assertEqual(replay.status_code, 400)

        mcp_client = APIClient()
        mcp_client.credentials(HTTP_AUTHORIZATION=f'Bearer {access_token}')
        after_replay = mcp_client.post(
            '/api/mcp/', {'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}, format='json',
        )
        self.assertEqual(after_replay.status_code, 401)

    def test_refresh_token_rotates_and_replay_revokes_entire_grant(self) -> None:
        flow = self.complete_oauth_flow()
        old_refresh = flow['refresh_token']

        rotated = self._post_form(
            '/api/mcp/oauth/token/',
            {
                'grant_type': 'refresh_token',
                'client_id': flow['client_id'],
                'refresh_token': old_refresh,
                'resource': self.resource_uri,
            },
        )
        self.assertEqual(rotated.status_code, 200, rotated.data)
        new_access = rotated.data['access_token']
        new_refresh = rotated.data['refresh_token']
        self.assertNotEqual(new_refresh, old_refresh)

        # Replaying the rotated old refresh token kills the whole grant (including new_access).
        replay = self._post_form(
            '/api/mcp/oauth/token/',
            {
                'grant_type': 'refresh_token',
                'client_id': flow['client_id'],
                'refresh_token': old_refresh,
                'resource': self.resource_uri,
            },
        )
        self.assertEqual(replay.status_code, 400)

        mcp_client = APIClient()
        mcp_client.credentials(HTTP_AUTHORIZATION=f'Bearer {new_access}')
        self.assertEqual(
            mcp_client.post(
                '/api/mcp/', {'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}, format='json',
            ).status_code,
            401,
        )

    def test_expiry_membership_removal_and_revocation_immediately_deny_access(self) -> None:
        flow = self.complete_oauth_flow()
        mcp_client = APIClient()
        mcp_client.credentials(HTTP_AUTHORIZATION=f'Bearer {flow["access_token"]}')
        self.assertEqual(
            mcp_client.post(
                '/api/mcp/', {'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}, format='json',
            ).status_code,
            200,
        )

        # Removing project membership ends access to that project immediately (#2752):
        # the connection itself stays valid, but its tool calls reach no project.
        ProjectMembership.objects.filter(user=self.user, project=self.project).delete()
        self.assertEqual(
            mcp_client.post(
                '/api/mcp/', {'jsonrpc': '2.0', 'id': 2, 'method': 'ping'}, format='json',
            ).status_code,
            200,
        )
        refused = mcp_client.post(
            '/api/mcp/',
            {
                'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call',
                'params': {'name': 'list_crops', 'arguments': {}},
            },
            format='json',
        )
        self.assertTrue(refused.data['result']['isError'])
        self.assertEqual(
            refused.data['result']['structuredContent']['error']['code'],
            'no_connected_project',
        )
        refresh_after_removal = self._post_form(
            '/api/mcp/oauth/token/',
            {
                'grant_type': 'refresh_token',
                'client_id': flow['client_id'],
                'refresh_token': flow['refresh_token'],
                'resource': self.resource_uri,
            },
        )
        self.assertEqual(refresh_after_removal.status_code, 200)
        self.assertEqual(refresh_after_removal.json()['scope'], ProjectApiToken.SCOPE_READ)

        # Joining the project again does not bring it back to the connection.
        ProjectMembership.objects.create(user=self.user, project=self.project, role='admin')
        self.assertFalse(McpOAuthGrantProject.objects.filter(project=self.project).exists())

        # Expiry still denies access immediately.
        token_obj = McpOAuthAccessToken.objects.latest('id')
        token_obj.expires_at = timezone.now() - timedelta(seconds=1)
        token_obj.save(update_fields=['expires_at'])
        expired_client = APIClient()
        expired_client.credentials(
            HTTP_AUTHORIZATION=f'Bearer {refresh_after_removal.json()["access_token"]}',
        )
        self.assertEqual(
            expired_client.post(
                '/api/mcp/', {'jsonrpc': '2.0', 'id': 4, 'method': 'ping'}, format='json',
            ).status_code,
            401,
        )

        # Fresh flow revoked through user connections endpoint.
        flow2 = self.complete_oauth_flow()
        grant = McpOAuthGrant.objects.latest('id')

        # Another user cannot revoke this connection.
        outsider = APIClient()
        outsider.force_authenticate(user=self.other_user)
        self.assertEqual(
            outsider.delete(f'/api/mcp/oauth/connections/{grant.id}/').status_code, 404,
        )

        owner = APIClient()
        owner.force_authenticate(user=self.user)
        listed = owner.get('/api/mcp/oauth/connections/')
        self.assertEqual(listed.status_code, 200)
        self.assertTrue(any(row['id'] == grant.id for row in listed.data))
        self.assertEqual(owner.get('/api/mcp/oauth/connections/?project=abc').status_code, 400)
        filtered = owner.get(f'/api/mcp/oauth/connections/?project={self.project.id}')
        self.assertEqual(filtered.status_code, 200)

        revoked = owner.delete(f'/api/mcp/oauth/connections/{grant.id}/')
        self.assertEqual(revoked.status_code, 200)
        self.assertEqual(revoked.data['status'], 'revoked')

        mcp_client2 = APIClient()
        mcp_client2.credentials(HTTP_AUTHORIZATION=f'Bearer {flow2["access_token"]}')
        self.assertEqual(
            mcp_client2.post(
                '/api/mcp/', {'jsonrpc': '2.0', 'id': 4, 'method': 'ping'}, format='json',
            ).status_code,
            401,
        )

    def test_mcp_oauth_token_is_refused_outside_mcp_endpoint_and_api_token_cannot_manage_oauth(
        self,
    ) -> None:
        flow = self.complete_oauth_flow()
        for spelling in (f'Bearer {flow["access_token"]}', f'bearer {flow["access_token"]}'):
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION=spelling)
            self.assertEqual(client.get('/api/crops/').status_code, 403)
            self.assertEqual(client.get('/api/auth/me/').status_code, 403)
            self.assertEqual(client.get('/api/mcp/oauth/connections/').status_code, 403)

        _, raw_pat = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='PAT', scope=ProjectApiToken.SCOPE_WRITE,
        )
        pat_client = APIClient()
        pat_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_pat}')
        self.assertEqual(pat_client.get('/api/mcp/oauth/connections/').status_code, 403)
        self.assertEqual(pat_client.get('/api/mcp/oauth/authorize/context/').status_code, 403)

    def test_rfc7009_revoke_endpoint_revokes_access_and_refresh_tokens(self) -> None:
        flow = self.complete_oauth_flow()
        response = self._post_form(
            '/api/mcp/oauth/revoke/',
            {'client_id': flow['client_id'], 'token': flow['refresh_token']},
        )
        self.assertEqual(response.status_code, 200)

        mcp_client = APIClient()
        mcp_client.credentials(HTTP_AUTHORIZATION=f'Bearer {flow["access_token"]}')
        self.assertEqual(
            mcp_client.post(
                '/api/mcp/', {'jsonrpc': '2.0', 'id': 1, 'method': 'ping'}, format='json',
            ).status_code,
            401,
        )


CLAUDE_CIMD_URL = 'https://claude.ai/oauth/mcp-oauth-client-metadata'
CLAUDE_CODE_CIMD_URL = 'https://claude.ai/oauth/claude-code-client-metadata'
CIMD_DOCUMENTS = {
    # Copies of the documents Claude and Claude Code publish (fetched 2026-12-18).
    CLAUDE_CIMD_URL: {
        'client_id': CLAUDE_CIMD_URL,
        'client_name': 'Claude',
        'client_uri': 'https://claude.ai',
        'redirect_uris': ['https://claude.ai/api/mcp/auth_callback'],
        'grant_types': [
            'authorization_code',
            'refresh_token',
            'urn:ietf:params:oauth:grant-type:jwt-bearer',
        ],
        'response_types': ['code'],
        'token_endpoint_auth_method': 'none',
    },
    CLAUDE_CODE_CIMD_URL: {
        'client_id': CLAUDE_CODE_CIMD_URL,
        'client_name': 'Claude Code',
        'client_uri': 'https://claude.ai',
        'redirect_uris': ['http://localhost/callback', 'http://127.0.0.1/callback'],
        'grant_types': ['authorization_code', 'refresh_token'],
        'response_types': ['code'],
        'application_type': 'native',
        'token_endpoint_auth_method': 'none',
    },
}


class McpCimdTestBase(McpOAuthTestBase):
    """Serves client ID metadata documents from memory instead of the network."""

    def setUp(self) -> None:
        super().setUp()
        cache.clear()
        self.addCleanup(cache.clear)
        self.documents = {url: dict(doc) for url, doc in CIMD_DOCUMENTS.items()}
        self.fetched: list[str] = []
        patcher = mock.patch.object(
            client_metadata, 'fetch_metadata_document', side_effect=self._fake_fetch,
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def _fake_fetch(self, parsed) -> tuple[bytes, int]:
        url = parsed.geturl()
        self.fetched.append(url)
        if url not in self.documents:
            raise OAuthError('invalid_client', 'The client metadata document is unavailable.')
        return json.dumps(self.documents[url]).encode('utf-8'), 300

    def authorize_params(self, client_id: str, redirect_uri: str, **extra: str) -> dict:
        _v, challenge = _pkce_pair()
        return {
            'client_id': client_id,
            'redirect_uri': redirect_uri,
            'response_type': 'code',
            'code_challenge': challenge,
            'code_challenge_method': 'S256',
            'scope': 'read write delete',
            'state': 'cimd-state',
            **extra,
        }

    def approve(self, params: dict, *, user=None, granted_scope: str | None = 'read'):
        session = APIClient()
        session.force_authenticate(user=user or self.user)
        body = {**params, 'decision': 'approve', 'project_id': self.project.id}
        if granted_scope:
            body['granted_scope'] = granted_scope
        return session.post('/api/mcp/oauth/authorize/decision/', body, format='json')


class McpClientIdMetadataDocumentTests(McpCimdTestBase):
    def test_claude_connects_through_its_metadata_document_without_registering(self) -> None:
        params = self.authorize_params(CLAUDE_CIMD_URL, self.redirect_uri)
        authorize = self.client.get('/api/mcp/oauth/authorize/', params)
        self.assertEqual(authorize.status_code, 302)

        session = APIClient()
        session.force_authenticate(user=self.user)
        context = session.get('/api/mcp/oauth/authorize/context/', params)
        self.assertEqual(context.status_code, 200, context.data)
        self.assertEqual(context.data['client_name'], 'Claude')
        self.assertEqual(context.data['client_id_host'], 'claude.ai')
        # Validation alone never stores a client (no writes from GET requests).
        self.assertFalse(McpOAuthClient.objects.exists())

        decision = self.approve(params)
        self.assertEqual(decision.status_code, 200, decision.data)
        code = parse_qs(urlsplit(decision.data['redirect_url']).query)['code'][0]
        client = McpOAuthClient.objects.get()
        self.assertEqual(client.client_id, CLAUDE_CIMD_URL)
        self.assertEqual(client.redirect_uris, [self.redirect_uri])
        # The document was fetched once and then served from the cache.
        self.assertEqual(self.fetched, [CLAUDE_CIMD_URL])

        token = self._post_form('/api/mcp/oauth/token/', {
            'grant_type': 'authorization_code',
            'client_id': CLAUDE_CIMD_URL,
            'code': code,
            'redirect_uri': self.redirect_uri,
            'code_verifier': 'a' * 64,
            'resource': self.resource_uri,
        })
        self.assertEqual(token.status_code, 200, token.data)
        self.assertEqual(token.data['scope'], 'read')
        refreshed = self._post_form('/api/mcp/oauth/token/', {
            'grant_type': 'refresh_token',
            'client_id': CLAUDE_CIMD_URL,
            'refresh_token': token.data['refresh_token'],
        })
        self.assertEqual(refreshed.status_code, 200, refreshed.data)

    def test_many_users_share_one_metadata_document_client(self) -> None:
        for index in range(3):
            user = User.objects.create_user(
                username=f'grower-{index}', email=f'grower-{index}@example.com', password='pw',
            )
            ProjectMembership.objects.create(user=user, project=self.project, role='member')
            decision = self.approve(
                self.authorize_params(CLAUDE_CIMD_URL, self.redirect_uri), user=user,
            )
            self.assertEqual(decision.status_code, 200, decision.data)
        self.assertEqual(McpOAuthClient.objects.count(), 1)
        self.assertEqual(McpOAuthGrant.objects.count(), 3)

    def test_claude_code_loopback_redirect_matches_on_any_port(self) -> None:
        for redirect in (
            'http://localhost:3118/callback',
            'http://127.0.0.1:53682/callback',
            'http://localhost/callback',
        ):
            with self.subTest(redirect=redirect):
                response = self.client.get(
                    '/api/mcp/oauth/authorize/',
                    self.authorize_params(CLAUDE_CODE_CIMD_URL, redirect),
                )
                self.assertEqual(response.status_code, 302)
        for redirect in (
            'http://localhost:3118/other',
            'http://localhost:3118/callback?x=1',
            'http://[::1]:3118/callback',
            'https://localhost:3118/callback',
            'http://evil.example:3118/callback',
        ):
            with self.subTest(redirect=redirect):
                response = self.client.get(
                    '/api/mcp/oauth/authorize/',
                    self.authorize_params(CLAUDE_CODE_CIMD_URL, redirect),
                )
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.data['error'], 'invalid_redirect_uri')

    def test_claude_code_completes_the_token_exchange_on_its_port(self) -> None:
        redirect = 'http://127.0.0.1:49152/callback'
        decision = self.approve(self.authorize_params(CLAUDE_CODE_CIMD_URL, redirect))
        self.assertEqual(decision.status_code, 200, decision.data)
        self.assertTrue(decision.data['redirect_url'].startswith(f'{redirect}?code='))
        code = parse_qs(urlsplit(decision.data['redirect_url']).query)['code'][0]
        token = self._post_form('/api/mcp/oauth/token/', {
            'grant_type': 'authorization_code',
            'client_id': CLAUDE_CODE_CIMD_URL,
            'code': code,
            'redirect_uri': redirect,
            'code_verifier': 'a' * 64,
        })
        self.assertEqual(token.status_code, 200, token.data)

    def test_registered_loopback_redirect_matches_on_any_port(self) -> None:
        client_id = self.register_client(
            redirect_uris=['http://127.0.0.1:6274/oauth/callback'],
        ).data['client_id']
        response = self.client.get(
            '/api/mcp/oauth/authorize/',
            self.authorize_params(client_id, 'http://127.0.0.1:50123/oauth/callback'),
        )
        self.assertEqual(response.status_code, 302)
        https_port = self.client.get(
            '/api/mcp/oauth/authorize/',
            self.authorize_params(self.register_client().data['client_id'],
                                  'https://claude.ai:8443/api/mcp/auth_callback'),
        )
        self.assertEqual(https_port.status_code, 400)

    def test_documents_that_do_not_identify_a_public_client_are_refused(self) -> None:
        url = 'https://client.example/oauth/metadata'
        base = {
            'client_id': url,
            'client_name': 'Example',
            'redirect_uris': ['https://client.example/callback'],
        }
        invalid_documents = {
            'other client_id': {**base, 'client_id': 'https://client.example/other'},
            'client secret': {**base, 'client_secret': 'secret'},
            'confidential': {**base, 'token_endpoint_auth_method': 'client_secret_basic'},
            'redirect elsewhere': {**base, 'redirect_uris': ['https://evil.example/callback']},
            'plain http redirect': {**base, 'redirect_uris': ['http://client.example/callback']},
            'no redirect': {**base, 'redirect_uris': []},
            'no code grant': {**base, 'grant_types': ['refresh_token']},
        }
        for label, document in invalid_documents.items():
            with self.subTest(label=label):
                cache.clear()
                self.documents[url] = document
                response = self.client.get(
                    '/api/mcp/oauth/authorize/',
                    self.authorize_params(url, 'https://client.example/callback'),
                )
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.data['error'], 'invalid_client')
        self.assertFalse(McpOAuthClient.objects.exists())

    def test_unsafe_client_id_urls_are_refused_before_any_fetch(self) -> None:
        for client_id in (
            'https://127.0.0.1/oauth/metadata',
            'https://[::1]/oauth/metadata',
            'https://localhost/oauth/metadata',
            'https://client.example:8443/oauth/metadata',
            'https://client.example/',
            'https://client.example/a/../metadata',
            'https://user@client.example/metadata',
            'https://client.example/metadata#fragment',
            'https://bücher.example/metadata',
            'https://client.example/métadonnées',
        ):
            with self.subTest(client_id=client_id):
                response = self.client.get(
                    '/api/mcp/oauth/authorize/',
                    self.authorize_params(client_id, 'https://client.example/callback'),
                )
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.data['error'], 'invalid_client')
        self.assertEqual(self.fetched, [])

    def test_a_deactivated_metadata_document_client_is_refused(self) -> None:
        McpOAuthClient.objects.create(
            client_id=CLAUDE_CIMD_URL,
            client_name='Claude',
            redirect_uris=[self.redirect_uri],
            is_active=False,
        )
        response = self.client.get(
            '/api/mcp/oauth/authorize/',
            self.authorize_params(CLAUDE_CIMD_URL, self.redirect_uri),
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data['error'], 'invalid_client')
        self.assertEqual(self.fetched, [])

    def test_fetches_that_miss_the_cache_are_limited_per_address(self) -> None:
        with mock.patch.object(
            client_metadata.ClientMetadataFetchThrottle, 'rate', '2/hour', create=True,
        ):
            statuses = []
            for index in range(3):
                url = f'https://client{index}.example/oauth/metadata'
                self.documents[url] = {
                    'client_id': url,
                    'redirect_uris': [f'https://client{index}.example/callback'],
                }
                statuses.append(self.client.get(
                    '/api/mcp/oauth/authorize/',
                    self.authorize_params(url, f'https://client{index}.example/callback'),
                ).status_code)
            # A cached document is still served after the budget is spent.
            cached = self.client.get(
                '/api/mcp/oauth/authorize/',
                self.authorize_params(
                    'https://client0.example/oauth/metadata', 'https://client0.example/callback',
                ),
            )
        self.assertEqual(statuses, [302, 302, 429])
        self.assertEqual(cached.status_code, 302)

    def test_consent_without_an_explicit_choice_grants_read_only(self) -> None:
        decision = self.approve(
            self.authorize_params(CLAUDE_CIMD_URL, self.redirect_uri), granted_scope=None,
        )
        self.assertEqual(decision.status_code, 200, decision.data)
        self.assertEqual(
            list(McpOAuthGrant.objects.get().grant_projects.values_list('scope', flat=True)),
            [ProjectApiToken.SCOPE_READ],
        )


def _http_response(
    body: bytes = b'{}', *, status: str = '200 OK', headers: dict | None = None,
) -> bytes:
    fields = {
        'Content-Type': 'application/json',
        'Content-Length': str(len(body)),
        **(headers or {}),
    }
    head = f'HTTP/1.1 {status}\r\n' + ''.join(
        f'{name}: {value}\r\n' for name, value in fields.items() if value is not None
    )
    return head.encode('ascii') + b'\r\n' + body


class _ScriptedPeer:
    """The far end of a socket pair: reads the request, then sends scripted parts."""

    def __init__(self, parts: list[bytes], delay: float, *, read_request: bool) -> None:
        self.client, self._server = socket.socketpair()
        self.request = b''
        self._parts = parts
        self._delay = delay
        self._read_request = read_request
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def _run(self) -> None:
        try:
            while self._read_request and b'\r\n\r\n' not in self.request:
                chunk = self._server.recv(4096)
                if not chunk:
                    return
                self.request += chunk
            for part in self._parts:
                self._server.sendall(part)
                if self._delay:
                    time.sleep(self._delay)
        except OSError:
            pass
        finally:
            self._server.close()

    def stop(self) -> None:
        self.client.close()
        self._thread.join(timeout=5)


def _drip(data: bytes) -> list[bytes]:
    return [bytes([byte]) for byte in data]


class McpClientMetadataFetchTests(APITestCase):
    """The outbound fetch: public addresses only, pinned connection, no redirects, limits."""

    url = 'https://client.example/oauth/metadata'

    def _fetch(
        self,
        *,
        addresses: tuple[str, ...] = ('93.184.215.14',),
        parts: list[bytes] | None = None,
        delay: float = 0.0,
        tls: bool = False,
        total_seconds: float | None = None,
    ):
        infos = [
            (socket.AF_INET6 if ':' in address else socket.AF_INET, socket.SOCK_STREAM, 6, '',
             (address, 443))
            for address in addresses
        ]
        peer = _ScriptedPeer(
            [_http_response()] if parts is None else parts, delay, read_request=not tls,
        )
        self.addCleanup(peer.stop)
        with ExitStack() as stack:
            stack.enter_context(
                mock.patch.object(client_metadata.socket, 'getaddrinfo', return_value=infos),
            )
            connect = stack.enter_context(mock.patch.object(
                client_metadata.socket, 'create_connection', return_value=peer.client,
            ))
            wrap = None
            if not tls:
                wrap = stack.enter_context(mock.patch.object(
                    client_metadata, '_wrap_tls', side_effect=lambda raw, host: raw,
                ))
            if total_seconds is not None:
                stack.enter_context(
                    mock.patch.object(client_metadata, 'TOTAL_TIMEOUT_SECONDS', total_seconds),
                )
            parsed = client_metadata.validate_client_id_url(self.url)
            result = client_metadata.fetch_metadata_document(parsed)
        return result, connect, wrap, peer

    def _assert_cut_off_at_the_deadline(self, **fetch_kwargs) -> None:
        started = time.monotonic()
        with self.assertRaises(OAuthError) as raised:
            self._fetch(total_seconds=0.5, delay=0.05, **fetch_kwargs)
        self.assertLess(time.monotonic() - started, 1.5)
        self.assertEqual(raised.exception.description, client_metadata.TOO_SLOW_MESSAGE)
        self._assert_nothing_left_running()

    def _assert_nothing_left_running(self) -> None:
        for _ in range(100):
            if not any(t.name == 'mcp-cimd-watchdog' for t in threading.enumerate()):
                break
            time.sleep(0.01)
        else:
            self.fail('The fetch watchdog thread is still running.')
        slots = client_metadata._fetch_slots
        acquired = [slots.acquire(blocking=False) for _ in range(
            client_metadata.MAX_CONCURRENT_FETCHES,
        )]
        for taken in acquired:
            if taken:
                slots.release()
        self.assertTrue(all(acquired))

    def test_missing_client_name_falls_back_to_a_host_name_that_fits_the_column(self) -> None:
        host = '.'.join(['a' * 60] * 3) + '.example'
        client_id = f'https://{host}/client.json'
        raw = json.dumps({
            'client_id': client_id,
            'redirect_uris': [f'https://{host}/cb'],
        }).encode()
        metadata = client_metadata.parse_metadata_document(raw, client_id)
        self.assertLessEqual(
            len(metadata.client_name), McpOAuthClient._meta.get_field('client_name').max_length,
        )
        self.assertTrue(host.startswith(metadata.client_name))

    def test_connects_to_the_checked_address_with_the_original_host_name(self) -> None:
        (body, seconds), connect, wrap, peer = self._fetch(
            parts=[_http_response(headers={'Cache-Control': 'public, max-age=600'})],
        )
        self.assertEqual(body, b'{}')
        self.assertEqual(seconds, 600)
        self.assertEqual(connect.call_args.args[0], ('93.184.215.14', 443))
        self.assertEqual(wrap.call_args.args[1], 'client.example')
        self.assertTrue(peer.request.startswith(b'GET /oauth/metadata HTTP/1.1\r\n'))
        self.assertIn(b'\r\nHost: client.example\r\n', peer.request)
        self.assertIn(b'\r\nAccept-Encoding: identity\r\n', peer.request)
        self._assert_nothing_left_running()

    def test_tls_verifies_the_certificate_and_host_name(self) -> None:
        context = client_metadata._tls_context()
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.minimum_version, ssl.TLSVersion.TLSv1_2)

    def test_private_and_special_addresses_are_never_contacted(self) -> None:
        for addresses in (
            ('127.0.0.1',),
            ('10.0.0.7',),
            ('192.168.1.20',),
            ('169.254.169.254',),
            ('100.64.0.1',),
            ('::1',),
            ('fd00::1',),
            ('::ffff:127.0.0.1',),
            ('64:ff9b::a9fe:a9fe',),
            ('64:ff9b::7f00:1',),
            ('64:ff9b:1::a00:7',),
            ('::ffff:0:a9fe:a9fe',),
            ('::127.0.0.1',),
            ('2002:7f00:1::1',),
            ('2001:0:4136:e378:8000:63bf:3fff:fdd2',),
            ('93.184.215.14', '10.0.0.7'),
        ):
            with self.subTest(addresses=addresses):
                with mock.patch.object(client_metadata, '_connect') as connect:
                    with self.assertRaises(OAuthError) as raised:
                        self._fetch(addresses=addresses)
                connect.assert_not_called()
                self.assertEqual(raised.exception.error, 'invalid_client')
                self.assertEqual(
                    raised.exception.description, client_metadata.UNREACHABLE_HOST_MESSAGE,
                )

    def test_translated_addresses_of_public_hosts_are_allowed(self) -> None:
        for address in ('64:ff9b::5db8:d70e', '::ffff:0:5db8:d70e', '2606:4700::1111'):
            with self.subTest(address=address):
                (body, _seconds), connect, _wrap, _peer = self._fetch(addresses=(address,))
                self.assertEqual(body, b'{}')
                self.assertEqual(connect.call_args.args[0], (address, 443))

    def test_unknown_and_private_hosts_get_the_same_answer(self) -> None:
        parsed = client_metadata.validate_client_id_url(self.url)
        with mock.patch.object(
            client_metadata.socket, 'getaddrinfo', side_effect=socket.gaierror('no such name'),
        ), self.assertLogs(client_metadata.logger, 'INFO') as logs:
            with self.assertRaises(OAuthError) as raised:
                client_metadata.fetch_metadata_document(parsed)
        self.assertEqual(raised.exception.description, client_metadata.UNREACHABLE_HOST_MESSAGE)
        self.assertIn('cannot be resolved', logs.output[0])

    def test_slow_dns_is_bounded_by_the_deadline(self) -> None:
        release = threading.Event()
        self.addCleanup(release.set)

        def hanging_lookup(*args, **kwargs):
            release.wait(5)
            raise socket.gaierror('released')

        parsed = client_metadata.validate_client_id_url(self.url)
        started = time.monotonic()
        with mock.patch.object(client_metadata, 'TOTAL_TIMEOUT_SECONDS', 0.3), \
                mock.patch.object(client_metadata.socket, 'getaddrinfo', hanging_lookup):
            with self.assertRaises(OAuthError) as raised:
                client_metadata.fetch_metadata_document(parsed)
        self.assertLess(time.monotonic() - started, 2)
        self.assertEqual(raised.exception.description, client_metadata.TOO_SLOW_MESSAGE)

    def test_concurrent_fetches_are_capped_per_process(self) -> None:
        slots = threading.BoundedSemaphore(1)
        slots.acquire()
        parsed = client_metadata.validate_client_id_url(self.url)
        with mock.patch.object(client_metadata, '_fetch_slots', slots), \
                mock.patch.object(client_metadata.socket, 'getaddrinfo') as lookup:
            with self.assertRaises(OAuthError) as raised:
                client_metadata.fetch_metadata_document(parsed)
        self.assertEqual(raised.exception.status_code, 429)
        lookup.assert_not_called()

    def test_redirects_errors_wrong_types_compression_and_large_documents_are_refused(
        self,
    ) -> None:
        oversized = b' ' * (client_metadata.MAX_DOCUMENT_BYTES + 1)
        for response in (
            _http_response(status='302 Found', headers={'Location': 'https://10.0.0.7/x'}),
            _http_response(status='404 Not Found'),
            _http_response(headers={'Content-Type': 'text/html'}),
            _http_response(headers={'Content-Length': '999999'}),
            _http_response(oversized, headers={'Content-Length': None}),
            _http_response(headers={'Content-Encoding': 'gzip'}),
            _http_response(headers={'Content-Encoding': 'deflate'}),
            b'not http at all\r\n\r\n',
        ):
            with self.subTest(response=response[:60]):
                with self.assertRaises(OAuthError) as raised:
                    self._fetch(parts=[response])
                self.assertEqual(raised.exception.error, 'invalid_client')
        self._assert_nothing_left_running()

    def test_a_document_that_arrives_before_the_deadline_is_read_completely(self) -> None:
        body = b'{"client_id": "' + b'x' * 60 + b'"}'
        (fetched, _seconds), _connect, _wrap, _peer = self._fetch(
            parts=_drip(_http_response(body)), delay=0.001,
        )
        self.assertEqual(fetched, body)

    def test_a_slowly_sent_body_is_cut_off_at_the_deadline(self) -> None:
        head = _http_response(b'', headers={'Content-Length': '200'})
        self._assert_cut_off_at_the_deadline(parts=[head, *_drip(b'x' * 200)])

    def test_slowly_sent_headers_are_cut_off_at_the_deadline(self) -> None:
        self._assert_cut_off_at_the_deadline(
            parts=[b'HTTP/1.1 200 OK\r\n', *_drip(b'X-Padding: ' + b'a' * 200)],
        )

    def test_slow_chunk_framing_is_cut_off_at_the_deadline(self) -> None:
        head = _http_response(
            b'', headers={'Content-Length': None, 'Transfer-Encoding': 'chunked'},
        )
        self._assert_cut_off_at_the_deadline(parts=[head, *_drip(b'1;' + b'e' * 200)])

    def test_a_compressed_body_of_empty_blocks_is_refused_without_reading_it(self) -> None:
        head = _http_response(
            b'',
            headers={
                'Content-Length': None,
                'Transfer-Encoding': 'chunked',
                'Content-Encoding': 'deflate',
            },
        )
        empty_stored_blocks = [b'5\r\n\x00\x00\x00\xff\xff\r\n'] * 200
        started = time.monotonic()
        with self.assertRaises(OAuthError) as raised:
            self._fetch(parts=[head, *empty_stored_blocks], delay=0.05, total_seconds=5)
        self.assertLess(time.monotonic() - started, 1)
        self.assertIn('compressed', raised.exception.description)
        self._assert_nothing_left_running()

    def test_a_slow_tls_handshake_is_cut_off_at_the_deadline(self) -> None:
        # A handshake record header announcing 16 KiB, then its bytes one at a time.
        self._assert_cut_off_at_the_deadline(
            parts=[b'\x16\x03\x03\x40\x00', *_drip(b'\x00' * 200)], tls=True,
        )

    def test_cache_lifetime_is_bounded(self) -> None:
        self.assertEqual(client_metadata._cache_seconds('max-age=0'), 300)
        self.assertEqual(client_metadata._cache_seconds(''), 3600)
        self.assertEqual(client_metadata._cache_seconds('max-age=9999999'), 86400)


class McpOAuthTokenRateLimitTests(McpOAuthTestBase):
    def test_token_endpoint_accepts_a_burst_from_one_shared_address(self) -> None:
        cache.clear()
        self.addCleanup(cache.clear)
        with mock.patch.object(
            McpOAuthTokenView, 'throttle_classes', [ReportingScopedRateThrottle],
        ):
            statuses = {
                self._post_form(
                    '/api/mcp/oauth/token/',
                    {'grant_type': 'refresh_token', 'client_id': 'x', 'refresh_token': 'y'},
                ).status_code
                for _ in range(120)
            }
        self.assertEqual(statuses, {400})
