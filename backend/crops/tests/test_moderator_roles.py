"""Invitations, removal and the record of the crop-library moderator role (#2923)."""
from __future__ import annotations

from datetime import timedelta
from typing import Any

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.data_export import build_personal_data_export
from accounts.guest_demo import create_guest_demo_session
from accounts.models import AccountTrustProfile
from accounts.services import _erase_account_references
from accounts.trust_retention import expire_trust_history
from crops.models import (
    PublicLibraryModeratorInvitation,
    PublicLibraryModeratorRequest,
    PublicLibraryModeratorRoleEvent,
)
from crops.permissions import (
    grant_public_library_moderator_access,
    is_public_library_moderator,
    public_library_moderator_users,
)
from notifications.models import Notification

User = get_user_model()

BASE = '/openfarmplanner/api/public-library/'
MODERATORS_URL = f'{BASE}moderators/'
INVITATIONS_URL = f'{BASE}moderator-invitations/'
EVENTS_URL = f'{BASE}moderator-role-events/'
REQUESTS_URL = f'{BASE}moderator-requests/'


def _user(name: str, **extra: Any) -> Any:
    extra.setdefault('is_active', True)
    return User.objects.create_user(
        username=name, email=f'{name}@example.com', password='pw', **extra,
    )


class ModeratorRoleTestCase(APITestCase):
    def setUp(self) -> None:
        self.admin = _user('admin', is_staff=True)
        self.grower = _user('grower')

    def as_user(self, user: Any) -> APIClient:
        client = APIClient()
        client.force_authenticate(user=User.objects.get(pk=user.pk))
        return client

    def invite(self, email: str = 'grower@example.com', *, by: Any = None):
        return self.as_user(by or self.admin).post(INVITATIONS_URL, {'email': email}, format='json')

    def answer(self, user: Any, invitation_id: int, action: str, **payload: Any):
        data = (
            {'team_name': 'Team Grower', 'languages': ['de'], **payload}
            if action == 'accept'
            else payload
        )
        return self.as_user(user).post(
            f'{INVITATIONS_URL}{invitation_id}/{action}/', data, format='json',
        )

    def is_moderator(self, user: Any) -> bool:
        return is_public_library_moderator(User.objects.get(pk=user.pk))

    def actions_of(self, user: Any) -> list[str]:
        return list(
            PublicLibraryModeratorRoleEvent.objects.filter(user=user)
            .order_by('id').values_list('action', flat=True)
        )

    def notification_types(self, user: Any) -> list[str]:
        return list(
            Notification.objects.filter(recipient=user).order_by('id')
            .values_list('notification_type', flat=True)
        )


class InvitationTests(ModeratorRoleTestCase):
    def test_invitation_notifies_without_granting_and_accept_grants(self) -> None:
        response = self.invite('GROWER@example.com')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertFalse(self.is_moderator(self.grower))
        self.assertEqual(
            self.notification_types(self.grower), [Notification.TYPE_MODERATOR_INVITATION],
        )
        mine = self.as_user(self.grower).get(f'{REQUESTS_URL}mine/')
        self.assertEqual(mine.data['invitation']['id'], response.data['id'])

        accepted = self.answer(self.grower, response.data['id'], 'accept')

        self.assertEqual(accepted.status_code, status.HTTP_204_NO_CONTENT)
        self.assertTrue(self.is_moderator(self.grower))
        self.assertIn(self.grower, public_library_moderator_users())
        self.assertEqual(
            self.notification_types(self.admin), [Notification.TYPE_MODERATOR_INVITATION_ACCEPTED],
        )
        self.assertEqual(self.actions_of(self.grower), ['invited', 'accepted'])
        self.assertFalse(Notification.objects.filter(recipient=self.grower, is_read=False).exists())
        self.assertFalse(AccountTrustProfile.objects.filter(
            user=self.grower, trust_level=AccountTrustProfile.TRUST_ESTABLISHED,
        ).exists())

    def test_declining_changes_nothing_and_tells_the_inviter(self) -> None:
        invitation_id = self.invite().data['id']

        response = self.answer(self.grower, invitation_id, 'decline')

        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(self.is_moderator(self.grower))
        self.assertFalse(PublicLibraryModeratorInvitation.objects.exists())
        self.assertEqual(
            self.notification_types(self.admin), [Notification.TYPE_MODERATOR_INVITATION_DECLINED],
        )
        self.assertEqual(self.invite().status_code, status.HTTP_201_CREATED)

    def test_every_admin_is_told_when_the_inviter_is_no_longer_one(self) -> None:
        second_admin = _user('second-admin', is_superuser=True)
        invitation_id = self.invite().data['id']
        User.objects.filter(pk=self.admin.pk).update(is_staff=False)

        self.answer(self.grower, invitation_id, 'accept')

        self.assertEqual(self.notification_types(self.admin), [])
        self.assertEqual(
            self.notification_types(second_admin),
            [Notification.TYPE_MODERATOR_INVITATION_ACCEPTED],
        )

    def test_a_withdrawn_or_answered_invitation_cannot_be_used_again(self) -> None:
        stale = self.invite().data['id']
        withdrawn = self.as_user(self.admin).post(f'{INVITATIONS_URL}{stale}/withdraw/')
        self.assertEqual(withdrawn.status_code, status.HTTP_204_NO_CONTENT)

        for action in ('accept', 'decline'):
            response = self.answer(self.grower, stale, action)
            self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
            self.assertEqual(response.data['code'], 'moderator_invitation_not_open')
        self.assertFalse(self.is_moderator(self.grower))

        current = self.invite().data['id']
        self.assertEqual(self.answer(self.grower, stale, 'accept').status_code, 404)
        self.assertEqual(self.answer(self.grower, current, 'accept').status_code, 204)
        self.assertEqual(self.answer(self.grower, current, 'accept').status_code, 404)
        self.assertEqual(
            self.as_user(self.admin).post(f'{INVITATIONS_URL}{current}/withdraw/').status_code, 404,
        )
        self.assertEqual(self.actions_of(self.grower).count('accepted'), 1)

    def test_only_the_invited_account_can_answer(self) -> None:
        other = _user('other')
        invitation_id = self.invite().data['id']

        for user in (other, self.admin):
            self.assertEqual(self.answer(user, invitation_id, 'accept').status_code, 404)

        self.assertTrue(PublicLibraryModeratorInvitation.objects.filter(pk=invitation_id).exists())
        self.assertFalse(self.is_moderator(other))

    def test_each_refused_address_names_its_reason(self) -> None:
        inactive = _user('inactive', is_active=False)
        demo = create_guest_demo_session().user
        moderator = _user('moderator')
        grant_public_library_moderator_access(moderator)
        applicant = _user('applicant')
        PublicLibraryModeratorRequest.objects.create(user=applicant, motivation='Please')
        self.invite()

        cases = {
            'nobody@example.com': 'moderator_invite_unknown_email',
            inactive.email: 'moderator_invite_inactive_account',
            demo.email: 'moderator_invite_demo_account',
            moderator.email: 'moderator_invite_already_moderator',
            self.admin.email: 'moderator_invite_already_moderator',
            applicant.email: 'moderator_invite_request_pending',
            self.grower.email: 'moderator_invite_already_invited',
        }
        for email, code in cases.items():
            with self.subTest(code=code, email=email):
                response = self.invite(email)
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(response.data['code'], code)
        self.assertEqual(PublicLibraryModeratorInvitation.objects.count(), 1)

    def test_an_invited_account_cannot_also_apply(self) -> None:
        self.invite()

        response = self.as_user(self.grower).post(
            REQUESTS_URL, {'motivation': 'Please'}, format='json',
        )

        self.assertEqual(response.data['code'], 'moderator_invitation_pending')
        self.assertFalse(PublicLibraryModeratorRequest.objects.exists())


class RemovalTests(ModeratorRoleTestCase):
    def setUp(self) -> None:
        super().setUp()
        grant_public_library_moderator_access(self.grower)

    def remove(self, user: Any, *, by: Any = None):
        return self.as_user(by or self.admin).post(f'{MODERATORS_URL}{user.pk}/remove/')

    def test_removal_ends_access_notifies_and_allows_inviting_again(self) -> None:
        permission = Permission.objects.get(codename='moderate_crop_species')
        self.grower.user_permissions.add(permission)

        response = self.remove(self.grower)

        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(self.is_moderator(self.grower))
        self.assertEqual(
            self.notification_types(self.grower), [Notification.TYPE_MODERATOR_ROLE_REMOVED],
        )
        self.assertEqual(self.remove(self.grower).status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.notification_types(self.grower).count('moderator_role_removed'), 1)
        self.assertEqual(self.invite().status_code, status.HTTP_201_CREATED)

    def test_giving_up_ends_access_and_allows_applying_again(self) -> None:
        response = self.as_user(self.grower).post(f'{MODERATORS_URL}give-up/')

        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(self.is_moderator(self.grower))
        self.assertEqual(self.actions_of(self.grower), ['given_up'])
        self.assertEqual(
            self.as_user(self.grower).post(f'{MODERATORS_URL}give-up/').status_code, 404,
        )
        applied = self.as_user(self.grower).post(
            REQUESTS_URL,
            {'motivation': 'Again', 'team_name': 'Grower Again', 'languages': ['de', 'en']},
            format='json',
        )
        self.assertEqual(applied.status_code, status.HTTP_201_CREATED)

    def test_admins_cannot_be_removed_or_give_up(self) -> None:
        other_admin = _user('other-admin', is_superuser=True)
        grant_public_library_moderator_access(other_admin)

        removed = self.remove(other_admin)
        given_up = self.as_user(other_admin).post(f'{MODERATORS_URL}give-up/')

        self.assertEqual(removed.data['code'], 'moderator_role_of_admin')
        self.assertEqual(given_up.data['code'], 'moderator_role_of_admin')
        mine = self.as_user(other_admin).get(f'{REQUESTS_URL}mine/')
        self.assertFalse(mine.data['can_give_up'])
        self.assertTrue(self.as_user(self.grower).get(f'{REQUESTS_URL}mine/').data['can_give_up'])

    def test_list_holds_every_moderator_and_open_invitation(self) -> None:
        superuser = _user('super', is_superuser=True)
        direct = _user('direct')
        direct.user_permissions.add(Permission.objects.get(codename='moderate_crop_species'))
        _user('gone', is_active=False, is_staff=True)
        invitee = _user('invitee')
        self.invite(invitee.email)

        response = self.as_user(self.admin).get(MODERATORS_URL)

        rows = {row['email']: row['is_admin'] for row in response.data['moderators']}
        self.assertEqual(rows, {
            self.admin.email: True, superuser.email: True,
            self.grower.email: False, direct.email: False,
        })
        self.assertEqual([row['email'] for row in response.data['invitations']], [invitee.email])


class PermissionTests(ModeratorRoleTestCase):
    def test_non_admins_and_moderators_get_403(self) -> None:
        moderator = _user('moderator')
        grant_public_library_moderator_access(moderator)
        invitation_id = self.invite().data['id']

        for user in (moderator, self.grower):
            client = self.as_user(user)
            for response in (
                client.get(MODERATORS_URL),
                client.get(EVENTS_URL),
                client.post(INVITATIONS_URL, {'email': 'x@example.com'}, format='json'),
                client.post(f'{INVITATIONS_URL}{invitation_id}/withdraw/'),
                client.post(f'{MODERATORS_URL}{moderator.pk}/remove/'),
            ):
                with self.subTest(user=user.username, path=response.request['PATH_INFO']):
                    self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(self.is_moderator(moderator))
        self.assertTrue(PublicLibraryModeratorInvitation.objects.exists())

    def test_anonymous_requests_are_refused(self) -> None:
        response = APIClient().get(MODERATORS_URL)
        self.assertIn(response.status_code, (401, 403))


class ApplicationDecisionTests(ModeratorRoleTestCase):
    def apply_and_decide(self, decision: str, note: str):
        application = PublicLibraryModeratorRequest.objects.create(
            user=self.grower, motivation='Please',
        )
        url = f'{REQUESTS_URL}{application.pk}/{decision}/'
        client = self.as_user(self.admin)
        return client.post(url, {'review_note': note}, format='json'), client, url

    def test_approval_and_rejection_notify_the_applicant_once(self) -> None:
        for decision, note, notification_type, context in (
            ('reject', 'Not yet.', 'moderator_request_rejected', {'review_note': 'Not yet.'}),
            ('approve', '', 'moderator_request_approved', {}),
        ):
            with self.subTest(decision=decision):
                response, client, url = self.apply_and_decide(decision, note)
                self.assertEqual(response.status_code, status.HTTP_200_OK)
                repeated = client.post(url)
                self.assertEqual(repeated.data['code'], 'moderator_request_not_pending')
                sent = Notification.objects.filter(
                    recipient=self.grower, notification_type=notification_type,
                )
                self.assertEqual([row.context for row in sent], [context])
        self.assertEqual(self.actions_of(self.grower), ['approved'])

    def test_unknown_request_id_is_404(self) -> None:
        response = self.as_user(self.admin).post(f'{REQUESTS_URL}999999/approve/')
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)


class RequestImmutabilityTests(ModeratorRoleTestCase):
    def test_a_request_cannot_be_changed_or_deleted(self) -> None:
        request_row = PublicLibraryModeratorRequest.objects.create(
            user=self.grower, motivation='Original',
        )
        url = f'{REQUESTS_URL}{request_row.pk}/'

        for user in (self.grower, self.admin):
            client = self.as_user(user)
            for response in (
                client.put(url, {'motivation': 'Changed'}, format='json'),
                client.patch(url, {'motivation': 'Changed'}, format='json'),
                client.delete(url),
            ):
                self.assertEqual(response.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)

        request_row.refresh_from_db()
        self.assertEqual(request_row.motivation, 'Original')

    def test_account_deletion_removes_notifications_naming_the_applicant(self) -> None:
        def named(target_id: int) -> Notification:
            return Notification.objects.create(
                recipient=self.admin,
                notification_type=Notification.TYPE_MODERATOR_REQUEST_SUBMITTED,
                target_type=Notification.TARGET_PUBLIC_LIBRARY_MODERATION,
                target_id=target_id,
                context={'name': 'grower@example.com'},
            )

        own = PublicLibraryModeratorRequest.objects.create(user=self.grower, motivation='Mine')
        other = PublicLibraryModeratorRequest.objects.create(
            user=_user('other'), motivation='Theirs',
        )
        kept = named(other.pk)
        named(own.pk)
        # Left behind by a request that was deleted while that was still possible.
        named(other.pk + 1000)

        _erase_account_references(self.grower)

        self.assertEqual(
            list(Notification.objects.filter(
                notification_type=Notification.TYPE_MODERATOR_REQUEST_SUBMITTED,
            )),
            [kept],
        )


class RecordTests(ModeratorRoleTestCase):
    def test_admins_read_who_did_what(self) -> None:
        invitation_id = self.invite().data['id']
        self.answer(self.grower, invitation_id, 'accept')

        rows = self.as_user(self.admin).get(EVENTS_URL).data['results']

        self.assertEqual(
            [(row['action'], row['user_label'], row['actor_label']) for row in rows],
            [
                ('accepted', self.grower.email, self.grower.email),
                ('invited', self.grower.email, self.admin.email),
            ],
        )

    def test_superseded_records_expire_and_the_current_one_stays(self) -> None:
        invitation_id = self.invite().data['id']
        self.answer(self.grower, invitation_id, 'accept')
        long_ago = timezone.now() - timedelta(days=200)
        PublicLibraryModeratorRoleEvent.objects.filter(superseded_at__isnull=False).update(
            superseded_at=long_ago,
        )

        result = expire_trust_history(now=timezone.now())

        self.assertEqual(result.deleted_moderator_role_events, 1)
        self.assertEqual(self.actions_of(self.grower), ['accepted'])

    def test_export_and_account_deletion_cover_the_records(self) -> None:
        invitation_id = self.invite().data['id']
        exported = build_personal_data_export(self.grower)
        self.assertEqual([row['id'] for row in exported['moderator_invitations']], [invitation_id])
        self.assertEqual([row['action'] for row in exported['moderator_role_events']], ['invited'])
        self.assertNotIn('actor_id', exported['moderator_role_events'][0])
        self.answer(self.grower, invitation_id, 'decline')

        _erase_account_references(self.grower)

        self.assertFalse(Notification.objects.filter(
            notification_type=Notification.TYPE_MODERATOR_INVITATION_DECLINED,
        ).exists())
        self.grower.delete()
        self.assertFalse(PublicLibraryModeratorRoleEvent.objects.exists())


class ModerationTeamTests(ModeratorRoleTestCase):
    def test_accept_and_apply_require_team_name_and_languages(self) -> None:
        invitation_id = self.invite().data['id']
        for bad in (
            {'team_name': '', 'languages': ['de']},
            {'team_name': '   ', 'languages': ['de']},
            {'team_name': 'A' * 256, 'languages': ['de']},
            {'team_name': 'Alice', 'languages': []},
            {'team_name': 'Alice', 'languages': ['zz']},
        ):
            res = self.as_user(self.grower).post(
                f'{INVITATIONS_URL}{invitation_id}/accept/', bad, format='json',
            )
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertIn('field', res.data)
        self.assertFalse(self.is_moderator(self.grower))

        bad_req = self.as_user(self.grower).post(
            REQUESTS_URL,
            {'motivation': 'Help', 'team_name': '', 'languages': ['de']},
            format='json',
        )
        self.assertEqual(bad_req.status_code, status.HTTP_400_BAD_REQUEST)

    def test_team_list_excludes_email_username_and_invitations(self) -> None:
        from accounts.models import PublicProfile
        from crops.models import PublicLibraryModeratorProfile

        mod = _user('team-mod')
        grant_public_library_moderator_access(mod)
        PublicLibraryModeratorProfile.objects.create(
            user=mod, team_name='Herb Mod', languages=['de', 'fr'],
        )
        no_profile = _user('silent-mod')
        grant_public_library_moderator_access(no_profile)
        pub_only = _user('pub-mod')
        grant_public_library_moderator_access(pub_only)
        PublicProfile.objects.create(user=pub_only, public_display_name='Public Display')
        # Open invitation must NOT appear in team list.
        self.invite('grower@example.com')

        res = self.as_user(mod).get(f'{MODERATORS_URL}team/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        members = res.data['members']
        self.assertEqual(len(members), 4)
        for member in members:
            self.assertEqual(set(member.keys()), {'user_id', 'name', 'languages', 'is_admin'})
        raw = str(res.data)
        self.assertNotIn('@example.com', raw)
        self.assertNotIn('silent-mod', raw)
        self.assertNotIn('grower', raw)

        by_id = {m['user_id']: m for m in members}
        self.assertEqual(by_id[mod.pk]['name'], 'Herb Mod')
        self.assertEqual(by_id[mod.pk]['languages'], ['de', 'fr'])
        self.assertEqual(by_id[no_profile.pk]['name'], '')
        self.assertEqual(by_id[no_profile.pk]['languages'], [])
        self.assertEqual(by_id[pub_only.pk]['name'], 'Public Display')
        self.assertTrue(by_id[self.admin.pk]['is_admin'])

        # Non-admin moderator still gets 403 on admin endpoints.
        for admin_url in (MODERATORS_URL, REQUESTS_URL, EVENTS_URL):
            self.assertEqual(
                self.as_user(mod).get(admin_url).status_code, status.HTTP_403_FORBIDDEN,
            )

        # Admin overview includes team_name and languages.
        overview = self.as_user(self.admin).get(MODERATORS_URL)
        self.assertEqual(overview.status_code, status.HTTP_200_OK)
        admin_row = next(r for r in overview.data['moderators'] if r['user_id'] == mod.pk)
        self.assertEqual(admin_row['team_name'], 'Herb Mod')
        self.assertEqual(admin_row['languages'], ['de', 'fr'])

    def test_profile_update_access_denied_and_cleared_on_end_or_reject(self) -> None:
        from crops.models import CropLibraryApiToken, PublicLibraryModeratorProfile

        # Apply -> reject clears team_name and languages on request.
        req_res = self.as_user(self.grower).post(
            REQUESTS_URL,
            {'motivation': 'Happy to help', 'team_name': 'Applicant Name', 'languages': ['es']},
            format='json',
        )
        self.assertEqual(req_res.status_code, status.HTTP_201_CREATED)
        rej = self.as_user(self.admin).post(
            f'{REQUESTS_URL}{req_res.data["id"]}/reject/',
            {'review_note': 'Not now'},
            format='json',
        )
        self.assertEqual(rej.status_code, status.HTTP_200_OK)
        rejected_row = PublicLibraryModeratorRequest.objects.get(pk=req_res.data['id'])
        self.assertEqual(rejected_row.team_name, '')
        self.assertEqual(rejected_row.languages, [])

        # Accept -> update -> give up deletes profile and revokes team access immediately.
        inv_id = self.invite().data['id']
        self.answer(self.grower, inv_id, 'accept', team_name='Initial', languages=['en'])
        self.assertTrue(
            PublicLibraryModeratorProfile.objects.filter(
                user=self.grower, team_name='Initial',
            ).exists(),
        )
        patched = self.as_user(self.grower).patch(
            f'{MODERATORS_URL}me/',
            {'team_name': 'Updated', 'languages': ['de', 'sv']},
            format='json',
        )
        self.assertEqual(patched.status_code, status.HTTP_200_OK)
        self.assertEqual(patched.data['team_name'], 'Updated')
        self.assertEqual(patched.data['languages'], ['de', 'sv'])

        # Data export contains own moderator_profile.
        export = build_personal_data_export(self.grower)
        self.assertEqual(export['moderator_profile']['team_name'], 'Updated')
        self.assertEqual(export['moderator_profile']['languages'], ['de', 'sv'])

        # Non-moderator and crop-library token are denied team/me endpoints.
        outsider = _user('outsider')
        self.assertEqual(
            self.as_user(outsider).get(f'{MODERATORS_URL}team/').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        _clt, clt_raw = CropLibraryApiToken.create_token(
            user=self.admin, name='Admin CLT', scope=CropLibraryApiToken.SCOPE_READ,
        )
        tok_client = APIClient()
        tok_client.credentials(HTTP_AUTHORIZATION=f'Bearer {clt_raw}')
        self.assertEqual(
            tok_client.get(f'{MODERATORS_URL}team/').status_code, status.HTTP_403_FORBIDDEN,
        )

        # Giving up removes profile and revokes access on the next request.
        self.assertEqual(
            self.as_user(self.grower).post(f'{MODERATORS_URL}give-up/').status_code, 204,
        )
        self.assertFalse(PublicLibraryModeratorProfile.objects.filter(user=self.grower).exists())
        self.assertEqual(
            self.as_user(self.grower).get(f'{MODERATORS_URL}team/').status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self.as_user(self.grower).get(f'{MODERATORS_URL}me/').status_code,
            status.HTTP_403_FORBIDDEN,
        )
