"""Risk-based crop-library contributions and reversible contributor trust (#2419).

Covers the contribution policy matrix (who may publish which field group live),
mixed submissions, the moderator controls (trust, emergency switch), the
recent-live feed, the conflict-aware revert and the grouped moderator summary.
"""

from __future__ import annotations

from typing import Any

from django.contrib.auth import get_user_model
from django.test import override_settings
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.consent import record_acceptance
from accounts.models import (
    AccountTrustProfile,
    AccountTrustTransition,
    CropLibraryPublicationSwitchEvent,
    DocumentConsent,
    PublicProfile,
)
from accounts.trust import (
    TrustChangeError,
    grant_established_trust,
    resolve_trust_level,
    set_contributor_trust,
)
from crops.models import CropSpecies
from crops.permissions import grant_public_library_moderator_access
from farm.models import (
    Crop,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
)
from farm.services.public_crops import (
    PUBLIC_CROP_EDITABLE_FIELDS,
    ensure_public_crop_revision,
    update_public_crop_directly,
    validate_contributed_values,
)
from notifications.models import Notification

User = get_user_model()

API = '/openfarmplanner/api'
SOURCE = {
    'url': 'https://example-seeds.org/spinach',
    'title': 'Example Seeds - Spinach',
    'kind': 'seed_supplier',
    'note': '',
}


@override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True)
class LiveContributionTestBase(APITestCase):
    """A protected general spinach entry, a moderator and one account per trust tier."""

    def setUp(self) -> None:
        self.project = Project.objects.create(name='Live project', slug='live-project')
        self.moderator = self._user('live-mod', 'Library Team')
        grant_public_library_moderator_access(self.moderator)
        grant_established_trust(self.moderator)
        self.ordinary = self._user('live-ordinary', 'Fresh Grower')
        self.trusted = self._user('live-trusted', 'Trusted Grower')
        grant_established_trust(self.trusted)
        self.species, _ = CropSpecies.objects.get_or_create(
            name_normalized='spinat',
            defaults={'name': 'Spinat', 'status': CropSpecies.STATUS_PUBLISHED},
        )
        PublicCrop.objects.filter(crop_species=self.species).delete()
        general = PublicCrop.objects.create(
            name='Spinat', variety='', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species, original_language_code='de', created_by=self.moderator,
            version=1, cultivation_types=['direct_sowing'], cultivation_type='direct_sowing',
            growth_duration_days=45, harvest_duration_days=20,
            germination_temperature_optimal_min_c=10.0, germination_temperature_optimal_max_c=20.0,
            row_spacing_m=0.25, notes='General spinach notes',
        )
        ensure_public_crop_revision(general)
        self.general = update_public_crop_directly(
            public_crop=general, user=self.moderator, data={},
            provenance_updates={'germination_temperature_optimal': {
                'status': 'curated', 'protected': True, 'sources': [SOURCE], 'scope': 'Field',
            }},
        )

    def _user(self, username: str, display_name: str) -> Any:
        user = User.objects.create_user(
            username=username, email=f'{username}@example.com', password='pw', is_active=True,
        )
        PublicProfile.objects.create(user=user, public_display_name=display_name)
        record_acceptance(user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        ProjectMembership.objects.get_or_create(
            project=self.project, user=user, defaults={'role': ProjectMembership.ROLE_ADMIN},
        )
        return user

    def _client(self, user: Any, **headers: str) -> APIClient:
        client = APIClient()
        client.force_authenticate(user=user)
        client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)
        for key, value in headers.items():
            client.defaults[key] = value
        return client

    def _local_spinach(self, *, variety: str = '', linked: bool = False, **values: Any) -> Crop:
        existing = Crop.objects.filter(project=self.project, name='Spinat', variety=variety).first()
        if existing is not None:
            # One local crop per name and variety in a project: update it.
            Crop.objects.filter(pk=existing.pk).update(**values)
            existing.refresh_from_db()
            return existing
        defaults: dict[str, Any] = {
            'project': self.project, 'name': 'Spinat', 'variety': variety,
            'crop_species': self.species, 'cultivation_types': ['direct_sowing'],
            'cultivation_type': 'direct_sowing', 'growth_duration_days': 45,
            'harvest_duration_days': 20, 'germination_temperature_optimal_min_c': 10.0,
            'germination_temperature_optimal_max_c': 20.0, 'row_spacing_m': 0.25,
            'notes': 'General spinach notes',
        }
        if linked:
            defaults.update(
                source_public_crop=self.general, source_public_version=self.general.version,
            )
        defaults.update(values)
        return Crop.objects.create(**defaults)

    def _publish(self, client: APIClient, crop: Crop, **extra: Any):
        return client.post(f'{API}/crops/{crop.id}/publish-public/', {
            'crop_species_id': self.species.id, 'original_language_code': 'de',
            'publish_as_general': False, 'accepted_public_library_terms': True, **extra,
        }, format='json')

    def _push(self, client: APIClient, crop: Crop, fields: list[str], **extra: Any):
        self.general.refresh_from_db()
        return client.post(f'{API}/crops/{crop.id}/public-sync/', {
            'public_crop_id': self.general.id, 'base_version': self.general.version,
            'pull_fields': [], 'push_fields': fields, **extra,
        }, format='json')

    def _pending(self, entry: PublicCrop) -> PublicCropChangeProposal | None:
        return PublicCropChangeProposal.objects.filter(
            public_crop=entry, status=PublicCropChangeProposal.STATUS_PENDING,
        ).first()

    def _live(self, entry: PublicCrop) -> list[PublicCropChangeProposal]:
        return list(PublicCropChangeProposal.objects.filter(
            public_crop=entry, status=PublicCropChangeProposal.STATUS_LIVE,
        ))

    def _set_trust(self, user: Any, level: str, reason: str = 'Test decision'):
        return self._client(self.moderator).post(
            f'{API}/public-crops/contributor-trust/{user.pk}/',
            {'level': level, 'reason': reason}, format='json',
        )


class ContributionPolicyMatrixTests(LiveContributionTestBase):
    """Who may publish which field group live, through project crops only."""

    def test_fresh_account_publishes_a_new_variety_but_not_over_protected_germination(self) -> None:
        variety = self._local_spinach(
            variety='Matador', germination_temperature_optimal_min_c=16.0,
            germination_temperature_optimal_max_c=24.0, sowing_depth_m=0.02,
            sowing_depth_max_m=0.03, growth_duration_days=50,
        )

        response = self._publish(self._client(self.ordinary), variety)

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        entry = PublicCrop.objects.get(crop_species=self.species, variety='Matador')
        self.assertEqual(entry.status, PublicCrop.STATUS_PUBLISHED)
        # The missing, low-risk sowing depth is live; the override of the
        # protected general range and the changed duration wait.
        self.assertAlmostEqual(entry.sowing_depth_m, 0.02)
        self.assertIsNone(entry.germination_temperature_optimal_min_c)
        self.assertIsNone(entry.growth_duration_days)
        reasons = {
            group['group']: group['reason']
            for group in response.data['contribution']['pending_groups']
        }
        self.assertEqual(reasons['germination_temperature_optimal'], 'protected')
        self.assertEqual(reasons['growth_duration_days'], 'overrides_inherited')
        pending = self._pending(entry)
        self.assertEqual(
            pending.proposed_data['germination_temperature_optimal_min_c'], 16.0,
        )
        [live] = self._live(entry)
        self.assertEqual(live.kind, PublicCropChangeProposal.KIND_NEW_PUBLISH)
        self.assertEqual(live.paired_contribution_id, pending.pk)
        self.assertEqual(pending.paired_contribution_id, live.pk)
        self.general.refresh_from_db()
        self.assertEqual(self.general.germination_temperature_optimal_min_c, 10.0)

    def test_ordinary_sync_fills_a_missing_value_live_and_queues_a_changed_one(self) -> None:
        local = self._local_spinach(
            linked=True, thousand_kernel_weight_g=9.5, growth_duration_days=60,
        )

        response = self._push(
            self._client(self.ordinary), local,
            ['thousand_kernel_weight_g', 'growth_duration_days'],
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.general.refresh_from_db()
        self.assertAlmostEqual(self.general.thousand_kernel_weight_g, 9.5)
        self.assertEqual(self.general.growth_duration_days, 45)
        self.assertEqual(self._pending(self.general).proposed_data, {'growth_duration_days': 60})
        [live] = self._live(self.general)
        self.assertEqual(live.proposed_data, {'thousand_kernel_weight_g': '9.50'})
        contribution = response.data['contribution']
        self.assertEqual(
            [group['group'] for group in contribution['live_groups']], ['thousand_kernel_weight_g'],
        )
        self.assertEqual(
            [group['reason'] for group in contribution['pending_groups']],
            ['changes_existing_value'],
        )

    def test_ordinary_free_text_is_reviewed(self) -> None:
        local = self._local_spinach(linked=True, notes='Spam link')

        response = self._push(self._client(self.ordinary), local, ['notes'])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['operation'], 'pending_moderation')
        self.general.refresh_from_db()
        self.assertEqual(self.general.notes, 'General spinach notes')
        self.assertEqual(self._live(self.general), [])

    def test_removing_a_published_value_is_reviewed_for_every_contributor(self) -> None:
        for user in (self.ordinary, self.trusted):
            with self.subTest(user=user.username):
                variety_name = f'Removal {user.username}'
                variety = self._local_spinach(
                    variety=variety_name, sowing_depth_m=0.02, sowing_depth_max_m=0.03,
                )
                client = self._client(user)
                self.assertEqual(self._publish(client, variety).status_code, 201)
                entry = PublicCrop.objects.get(variety=variety_name)
                self.assertAlmostEqual(entry.sowing_depth_m, 0.02)
                Crop.objects.filter(pk=variety.pk).update(
                    sowing_depth_m=None, sowing_depth_max_m=None,
                )

                response = self._publish(client, variety)

                self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
                entry.refresh_from_db()
                self.assertAlmostEqual(entry.sowing_depth_m, 0.02)
                reasons = {
                    group['group']: group['reason']
                    for group in response.data['contribution']['pending_groups']
                }
                self.assertEqual(reasons.get('sowing_depth'), 'removes_value')

    def test_trusted_contributor_changes_unprotected_values_but_protected_ones_wait(self) -> None:
        local = self._local_spinach(
            linked=True, growth_duration_days=52, germination_temperature_optimal_min_c=15.0,
            germination_temperature_optimal_max_c=25.0,
        )

        response = self._push(self._client(self.trusted), local, [
            'growth_duration_days', 'germination_temperature_optimal_min_c',
            'germination_temperature_optimal_max_c',
        ])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.general.refresh_from_db()
        self.assertEqual(self.general.growth_duration_days, 52)
        self.assertEqual(self.general.germination_temperature_optimal_min_c, 10.0)
        pending = self._pending(self.general)
        self.assertEqual(set(pending.proposed_data), {
            'germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c',
        })

    def test_trust_never_reaches_the_moderator_only_library_editor(self) -> None:
        response = self._client(self.trusted).patch(
            f'{API}/public-crops/{self.general.id}/',
            {'growth_duration_days': 99, 'base_version': self.general.version}, format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, response.data)
        self.assertEqual(response.data['code'], 'library_editor_moderator_required')

    def test_api_tokens_and_declared_agents_stay_reviewed(self) -> None:
        _token, raw = ProjectApiToken.create_token(
            user=self.trusted, project=self.project, name='Agent',
            scope=ProjectApiToken.SCOPE_WRITE,
        )
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        agent_client = self._client(self.trusted, HTTP_X_CLIENT_DECLARED_TYPE='agent')

        for client, reason in ((token_client, 'api_token'), (agent_client, 'declared_agent')):
            with self.subTest(reason=reason):
                variety = self._local_spinach(variety=f'Agent {reason}')
                response = self._publish(client, variety)
                self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
                self.assertEqual(
                    response.data['contribution']['whole_review_reason'], reason,
                )
                entry = PublicCrop.objects.get(variety=f'Agent {reason}')
                self.assertEqual(entry.status, PublicCrop.STATUS_DRAFT)

        local = self._local_spinach(linked=True, thousand_kernel_weight_g=9.5)
        response = self._push(agent_client, local, ['thousand_kernel_weight_g'])
        self.assertEqual(response.data['contribution']['whole_review_reason'], 'declared_agent')
        self.general.refresh_from_db()
        self.assertIsNone(self.general.thousand_kernel_weight_g)

    def test_review_required_account_queues_every_group(self) -> None:
        self.assertEqual(self._set_trust(self.ordinary, 'review_required').status_code, 200)
        local = self._local_spinach(linked=True, thousand_kernel_weight_g=9.5)

        response = self._push(self._client(self.ordinary), local, ['thousand_kernel_weight_g'])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(
            response.data['contribution']['whole_review_reason'], 'account_review_required',
        )
        self.general.refresh_from_db()
        self.assertIsNone(self.general.thousand_kernel_weight_g)

    def test_disabled_account_keeps_private_work_but_cannot_contribute(self) -> None:
        self.assertEqual(self._set_trust(self.ordinary, 'contributions_disabled').status_code, 200)
        client = self._client(self.ordinary)
        local = self._local_spinach(linked=True, thousand_kernel_weight_g=9.5)

        push = self._push(client, local, ['thousand_kernel_weight_g'])
        publish = self._publish(client, self._local_spinach(variety='Butterflay'))
        trade_names = client.put(
            f'{API}/public-crops/{self.general.id}/trade-names/', {'trade_names': {}},
            format='json',
        )
        private_edit = client.patch(
            f'{API}/crops/{local.id}/', {'notes': 'My own note'}, format='json',
        )

        for response in (push, publish, trade_names):
            self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, response.data)
            self.assertEqual(response.data['code'], 'library_contributions_disabled')
        self.assertEqual(private_edit.status_code, status.HTTP_200_OK, private_edit.data)
        self.assertFalse(PublicCropChangeProposal.objects.filter(proposed_by=self.ordinary).exists())

    def test_disabled_account_cannot_contribute_through_an_api_token(self) -> None:
        _token, raw = ProjectApiToken.create_token(
            user=self.ordinary, project=self.project, name='Agent',
            scope=ProjectApiToken.SCOPE_WRITE,
        )
        self.assertEqual(self._set_trust(self.ordinary, 'contributions_disabled').status_code, 200)
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')

        response = self._publish(token_client, self._local_spinach(variety='Token Disabled'))

        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN, response.data)
        self.assertEqual(response.data['code'], 'library_contributions_disabled')
        self.assertFalse(PublicCropChangeProposal.objects.filter(proposed_by=self.ordinary).exists())

    def test_emergency_switch_pauses_ordinary_direct_publication_immediately(self) -> None:
        moderator = self._client(self.moderator)
        paused = moderator.post(f'{API}/public-crops/contribution-policy/', {
            'direct_publication_enabled': False, 'reason': 'Spam wave', 'expected_enabled': True,
        }, format='json')
        self.assertEqual(paused.status_code, status.HTTP_200_OK, paused.data)
        self.assertFalse(paused.data['direct_publication_enabled'])
        local = self._local_spinach(linked=True, thousand_kernel_weight_g=9.5)

        ordinary = self._push(self._client(self.ordinary), local, ['thousand_kernel_weight_g'])

        self.assertEqual(
            ordinary.data['contribution']['whole_review_reason'], 'direct_publication_paused',
        )
        self.general.refresh_from_db()
        self.assertIsNone(self.general.thousand_kernel_weight_g)
        # Trusted contributors are a moderator's explicit decision; the switch
        # pauses ordinary direct publication only.
        local = self._local_spinach(linked=True, growth_duration_days=48)
        trusted = self._push(self._client(self.trusted), local, ['growth_duration_days'])
        self.assertEqual(trusted.status_code, status.HTTP_200_OK, trusted.data)
        self.general.refresh_from_db()
        self.assertEqual(self.general.growth_duration_days, 48)

        stale = moderator.post(f'{API}/public-crops/contribution-policy/', {
            'direct_publication_enabled': True, 'reason': 'Over', 'expected_enabled': True,
        }, format='json')
        self.assertEqual(stale.status_code, status.HTTP_409_CONFLICT, stale.data)
        resumed = moderator.post(f'{API}/public-crops/contribution-policy/', {
            'direct_publication_enabled': True, 'reason': 'Over', 'expected_enabled': False,
        }, format='json')
        self.assertTrue(resumed.data['direct_publication_enabled'])
        self.assertEqual(
            [event['reason'] for event in resumed.data['history']], ['Over', 'Spam wave'],
        )

    def test_invalid_values_fail_validation_for_every_account(self) -> None:
        local = self._local_spinach(linked=True)
        Crop.objects.filter(pk=local.pk).update(thousand_kernel_weight_g=-4)
        local.refresh_from_db()

        for user in (self.ordinary, self.trusted, self.moderator):
            with self.subTest(user=user.username):
                response = self._push(self._client(user), local, ['thousand_kernel_weight_g'])
                self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.data)
        self.general.refresh_from_db()
        self.assertIsNone(self.general.thousand_kernel_weight_g)
        self.assertFalse(PublicCropChangeProposal.objects.filter(public_crop=self.general).exists())

    def test_validating_a_contribution_leaves_the_published_values_untouched(self) -> None:
        local = self._local_spinach(variety='Leer', cultivation_types=[], cultivation_type='')

        validate_contributed_values(local, PUBLIC_CROP_EDITABLE_FIELDS)

        # Crop.clean() would default an empty method list; checking must not publish that default.
        self.assertEqual(local.cultivation_types, [])
        self.assertEqual(local.cultivation_type, '')

    def test_a_full_pending_queue_blocks_the_mixed_submission_before_anything_is_live(
        self,
    ) -> None:
        for index in range(20):
            PublicCropChangeProposal.objects.create(
                public_crop=PublicCrop.objects.create(
                    name=f'Filler {index}', status=PublicCrop.STATUS_DRAFT,
                    created_by=self.ordinary,
                ),
                kind=PublicCropChangeProposal.KIND_NEW_PUBLISH, summary='Filler',
                proposed_data={}, proposed_by=self.ordinary,
            )
        variety = self._local_spinach(variety='Matador', growth_duration_days=50)

        response = self._publish(self._client(self.ordinary), variety)

        self.assertEqual(response.status_code, status.HTTP_429_TOO_MANY_REQUESTS, response.data)
        self.assertFalse(PublicCrop.objects.filter(variety='Matador').exists())


class ContributorTrustApiTests(LiveContributionTestBase):
    def test_moderator_grants_and_revokes_trust_with_an_audit_trail(self) -> None:
        moderator = self._client(self.moderator)
        url = f'{API}/public-crops/contributor-trust/{self.ordinary.pk}/'

        granted = moderator.post(url, {
            'level': 'established', 'reason': 'Careful sources', 'expected_level': 'new',
        }, format='json')
        self.assertEqual(granted.status_code, status.HTTP_200_OK, granted.data)
        self.assertEqual(resolve_trust_level(self.ordinary), AccountTrustProfile.TRUST_ESTABLISHED)
        revoked = moderator.post(url, {'level': 'new', 'reason': 'Spam'}, format='json')

        self.assertEqual(revoked.data['trust_level'], 'new')
        self.assertEqual(resolve_trust_level(self.ordinary), AccountTrustProfile.TRUST_NEW)
        transitions = list(
            AccountTrustTransition.objects.filter(subject=self.ordinary).order_by('id'),
        )
        self.assertEqual(
            [(item.from_level, item.to_level, item.reason, item.actor_id) for item in transitions],
            [
                ('new', 'established', 'Careful sources', self.moderator.pk),
                ('established', 'new', 'Spam', self.moderator.pk),
            ],
        )
        self.assertEqual(
            [item['to_level'] for item in revoked.data['transitions']], ['new', 'established'],
        )
        self.assertEqual(revoked.data['transitions'][0]['actor'], {'display_name': 'Library Team'})
        # Trust grants no role.
        self.ordinary.refresh_from_db()
        self.assertFalse(self.ordinary.groups.exists())

    def test_trust_decisions_are_validated_and_guarded_against_races(self) -> None:
        moderator = self._client(self.moderator)
        url = f'{API}/public-crops/contributor-trust/{self.ordinary.pk}/'
        cases = (
            ({'level': 'established', 'reason': '  '}, 400, 'trust_reason_required'),
            ({'level': 'superuser', 'reason': 'x'}, 400, 'invalid_trust_level'),
            ({'level': 'new', 'reason': 'x'}, 400, 'trust_level_unchanged'),
            (
                {'level': 'established', 'reason': 'x', 'expected_level': 'review_required'},
                409, 'trust_level_changed',
            ),
        )
        for body, expected_status, code in cases:
            with self.subTest(code=code):
                response = moderator.post(url, body, format='json')
                self.assertEqual(response.status_code, expected_status, response.data)
                self.assertEqual(response.data['code'], code)
        self.assertFalse(AccountTrustTransition.objects.exists())

    def test_only_moderator_sessions_decide_and_never_on_themselves_or_other_moderators(
        self,
    ) -> None:
        other_moderator = self._user('live-mod-2', 'Second Moderator')
        grant_public_library_moderator_access(other_moderator)
        _token, raw = ProjectApiToken.create_token(
            user=self.moderator, project=self.project, name='Moderation read',
            scope=ProjectApiToken.SCOPE_WRITE, library_moderation_read=True,
        )
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        body = {'level': 'established', 'reason': 'x'}

        own = self._client(self.moderator).post(
            f'{API}/public-crops/contributor-trust/{self.moderator.pk}/', body, format='json',
        )
        peer = self._client(self.moderator).post(
            f'{API}/public-crops/contributor-trust/{other_moderator.pk}/',
            {'level': 'contributions_disabled', 'reason': 'x'}, format='json',
        )
        by_contributor = self._client(self.trusted).post(
            f'{API}/public-crops/contributor-trust/{self.ordinary.pk}/', body, format='json',
        )
        by_token = token_client.post(
            f'{API}/public-crops/contributor-trust/{self.ordinary.pk}/', body, format='json',
        )
        token_reads = [
            token_client.get(f'{API}/public-crops/{path}')
            for path in (
                'contributor-trust/', 'live-contributions/', 'contribution-stats/',
                'contribution-policy/',
            )
        ]

        self.assertEqual(own.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(peer.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(by_contributor.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(by_token.status_code, status.HTTP_403_FORBIDDEN)
        for response in token_reads:
            self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(resolve_trust_level(self.ordinary), AccountTrustProfile.TRUST_NEW)
        self.assertFalse(AccountTrustTransition.objects.exists())

    def test_a_trust_decision_takes_effect_on_the_next_request(self) -> None:
        local = self._local_spinach(linked=True, growth_duration_days=48)
        client = self._client(self.ordinary)
        self.assertEqual(self._push(client, local, ['growth_duration_days']).data['operation'],
                         'pending_moderation')
        PublicCropChangeProposal.objects.filter(public_crop=self.general).delete()

        self._set_trust(self.ordinary, 'established')
        response = self._push(client, local, ['growth_duration_days'])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.general.refresh_from_db()
        self.assertEqual(self.general.growth_duration_days, 48)

    def test_trust_list_names_restricted_accounts_by_public_name_only(self) -> None:
        self._set_trust(self.ordinary, 'review_required')

        response = self._client(self.moderator).get(
            f'{API}/public-crops/contributor-trust/', {'level': 'review_required'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['results'], [{
            'user_id': self.ordinary.pk, 'display_name': 'Fresh Grower',
            'trust_level': 'review_required',
            'updated_at': response.data['results'][0]['updated_at'],
        }])
        self.assertNotIn('live-ordinary', str(response.data))


class LiveFeedAndRevertTests(LiveContributionTestBase):
    def _fill_missing_values(self, user: Any, **values: Any) -> PublicCropChangeProposal:
        local = self._local_spinach(linked=True, **values)
        response = self._push(self._client(user), local, list(values))
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return PublicCropChangeProposal.objects.get(
            pk=response.data['contribution']['live_contribution'],
        )

    def test_the_feed_lists_live_contributions_and_seeing_is_not_reviewing(self) -> None:
        live = self._fill_missing_values(self.ordinary, thousand_kernel_weight_g=9.5)
        moderator = self._client(self.moderator)

        feed = moderator.get(f'{API}/public-crops/live-contributions/', {'seen': 'unseen'})
        by_author = moderator.get(
            f'{API}/public-crops/live-contributions/', {'contributor': 'fresh'},
        )
        other_author = moderator.get(
            f'{API}/public-crops/live-contributions/', {'contributor': 'trusted'},
        )
        queue = moderator.get(f'{API}/public-crops/moderation-queue/', {'status': 'all'})
        seen = moderator.post(
            f'{API}/public-crops/live-contributions/mark-seen/', {'ids': [live.pk]}, format='json',
        )

        self.assertEqual([row['id'] for row in feed.data['results']], [live.pk])
        row = feed.data['results'][0]
        self.assertEqual(row['contributor']['display_name'], 'Fresh Grower')
        self.assertEqual(row['changed_fields'], ['thousand_kernel_weight_g'])
        self.assertEqual([item['id'] for item in by_author.data['results']], [live.pk])
        self.assertEqual(other_author.data['results'], [])
        self.assertNotIn(live.pk, [item['id'] for item in queue.data['results']])
        self.assertEqual(seen.data, {'updated': 1})
        live.refresh_from_db()
        self.assertEqual(live.status, PublicCropChangeProposal.STATUS_LIVE)
        self.assertEqual(live.moderator_seen_by_id, self.moderator.pk)
        self.assertIsNone(live.reviewed_by_id)
        self.assertEqual(
            moderator.get(
                f'{API}/public-crops/live-contributions/', {'seen': 'unseen'},
            ).data['results'],
            [],
        )

    def test_the_contributor_sees_published_directly_never_an_approval(self) -> None:
        live = self._fill_missing_values(self.ordinary, thousand_kernel_weight_g=9.5)

        response = self._client(self.ordinary).get(f'{API}/public-crops/my-contributions/')

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        [row] = response.data['results']
        self.assertEqual((row['id'], row['status'], row['reviewer']), (live.pk, 'live', None))
        self.assertEqual(response.data['status_counts']['live'], 1)
        self.assertFalse(row['can_withdraw'])

    def test_revert_restores_unchanged_groups_and_keeps_a_later_edit(self) -> None:
        live = self._fill_missing_values(
            self.ordinary, thousand_kernel_weight_g=9.5, sowing_depth_m=0.02,
            sowing_depth_max_m=0.03,
        )
        self.general.refresh_from_db()
        later = update_public_crop_directly(
            public_crop=self.general, user=self.moderator, data={'thousand_kernel_weight_g': 11.0},
            base_version=self.general.version,
        )
        moderator = self._client(self.moderator)

        preview = moderator.get(f'{API}/public-crops/live-contributions/{live.pk}/revert-preview/')
        statuses = {group['group']: group['status'] for group in preview.data['groups']}
        stale = moderator.post(
            f'{API}/public-crops/live-contributions/{live.pk}/revert/',
            {'expected_version': later.version - 1}, format='json',
        )
        reverted = moderator.post(
            f'{API}/public-crops/live-contributions/{live.pk}/revert/',
            {'expected_version': later.version}, format='json',
        )

        self.assertEqual(
            statuses, {'thousand_kernel_weight_g': 'conflict', 'sowing_depth': 'revertible'},
        )
        self.assertEqual(stale.status_code, status.HTTP_409_CONFLICT, stale.data)
        self.assertEqual(stale.data['code'], 'live_contribution_revert_stale')
        self.assertEqual(reverted.status_code, status.HTTP_200_OK, reverted.data)
        self.general.refresh_from_db()
        self.assertIsNone(self.general.sowing_depth_m)
        self.assertAlmostEqual(self.general.thousand_kernel_weight_g, 11.0)
        self.assertEqual(self.general.version, later.version + 1)
        live.refresh_from_db()
        self.assertEqual(live.status, PublicCropChangeProposal.STATUS_REVERTED)
        self.assertEqual(live.revert_result['conflict_groups'], ['thousand_kernel_weight_g'])
        notice = Notification.objects.get(
            recipient=self.ordinary,
            notification_type=Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED,
        )
        self.assertEqual(notice.context['status'], 'reverted')

    def test_revert_drops_provenance_the_contribution_brought_in(self) -> None:
        local = self._local_spinach(linked=True, growth_duration_days=52)
        response = self._push(
            self._client(self.trusted), local, ['growth_duration_days'],
            proposed_provenance={'growth_duration_days': {'sources': [SOURCE], 'scope': 'Trial'}},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.general.refresh_from_db()
        self.assertIn('growth_duration_days', self.general.field_provenance)
        live_id = response.data['contribution']['live_contribution']

        reverted = self._client(self.moderator).post(
            f'{API}/public-crops/live-contributions/{live_id}/revert/',
            {'expected_version': self.general.version}, format='json',
        )

        self.assertEqual(reverted.status_code, status.HTTP_200_OK, reverted.data)
        self.general.refresh_from_db()
        self.assertEqual(self.general.growth_duration_days, 45)
        self.assertNotIn('growth_duration_days', self.general.field_provenance)
        self.assertIn('germination_temperature_optimal', self.general.field_provenance)

    def test_reverting_a_live_variety_removes_it_once_its_reviewed_half_is_decided(self) -> None:
        variety = self._local_spinach(variety='Matador', growth_duration_days=50)
        response = self._publish(self._client(self.ordinary), variety)
        entry = PublicCrop.objects.get(variety='Matador')
        live_id = response.data['contribution']['live_contribution']
        moderator = self._client(self.moderator)
        url = f'{API}/public-crops/live-contributions/{live_id}/revert/'

        blocked = moderator.post(url, {'expected_version': entry.version}, format='json')
        self.assertEqual(blocked.status_code, status.HTTP_409_CONFLICT, blocked.data)
        self.assertEqual(blocked.data['code'], 'live_contribution_revert_paired_proposal_pending')
        PublicCropChangeProposal.objects.filter(pk=self._pending(entry).pk).update(
            status=PublicCropChangeProposal.STATUS_REJECTED,
        )
        reverted = moderator.post(url, {'expected_version': entry.version}, format='json')

        self.assertEqual(reverted.status_code, status.HTTP_200_OK, reverted.data)
        entry.refresh_from_db()
        self.assertEqual(entry.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(entry.removal_reason, PublicCrop.REMOVAL_REASON_CONTRIBUTION_REVERTED)

    def test_contributors_cannot_see_the_feed_or_revert(self) -> None:
        live = self._fill_missing_values(self.ordinary, thousand_kernel_weight_g=9.5)
        client = self._client(self.trusted)

        feed = client.get(f'{API}/public-crops/live-contributions/')
        revert = client.post(
            f'{API}/public-crops/live-contributions/{live.pk}/revert/',
            {'expected_version': 3}, format='json',
        )

        self.assertEqual(feed.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(revert.status_code, status.HTTP_403_FORBIDDEN)

    def test_moderators_get_one_grouped_summary_and_counts(self) -> None:
        self._fill_missing_values(self.ordinary, thousand_kernel_weight_g=9.5)
        local = self._local_spinach(linked=True, growth_duration_days=60, notes='Other notes')
        self._push(self._client(self.ordinary), local, ['growth_duration_days', 'notes'])

        summaries = Notification.objects.filter(
            notification_type=Notification.TYPE_CROP_LIBRARY_MODERATION_SUMMARY,
        )
        self.assertEqual(
            list(summaries.values_list('recipient_id', 'is_read')), [(self.moderator.pk, False)],
        )
        self.assertEqual(summaries.get().context, {'pending': 1, 'unseen_live': 1})
        stats = self._client(self.moderator).get(f'{API}/public-crops/contribution-stats/')
        self.assertEqual(stats.status_code, status.HTTP_200_OK, stats.data)
        self.assertEqual(
            {key: stats.data[key] for key in ('queued', 'live', 'reverted', 'unseen_live')},
            {'queued': 1, 'live': 1, 'reverted': 0, 'unseen_live': 1},
        )

        live_ids = list(
            PublicCropChangeProposal.objects.filter(status='live').values_list('id', flat=True),
        )
        self._client(self.moderator).post(
            f'{API}/public-crops/live-contributions/mark-seen/', {'ids': live_ids}, format='json',
        )
        self.assertEqual(summaries.get().context, {'pending': 1, 'unseen_live': 0})
        self.assertFalse(summaries.get().is_read)


@override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=False)
class ContributorTrustInactiveTests(LiveContributionTestBase):
    """Until #2419 is activated, contributions route exactly as before it."""

    def test_a_fresh_account_queues_its_whole_new_variety_as_before(self) -> None:
        variety = self._local_spinach(
            variety='Matador', sowing_depth_m=0.02, sowing_depth_max_m=0.03,
        )

        response = self._publish(self._client(self.ordinary), variety)

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        self.assertEqual(response.data['operation'], 'pending_moderation')
        entry = PublicCrop.objects.get(crop_species=self.species, variety='Matador')
        self.assertEqual(entry.status, PublicCrop.STATUS_DRAFT)
        [proposal] = PublicCropChangeProposal.objects.filter(public_crop=entry)
        self.assertEqual(proposal.kind, PublicCropChangeProposal.KIND_NEW_PUBLISH)
        self.assertEqual(proposal.status, PublicCropChangeProposal.STATUS_PENDING)
        self.assertIsNone(proposal.paired_contribution_id)
        self.assertFalse(PublicCropChangeProposal.objects.filter(
            status__in=(
                PublicCropChangeProposal.STATUS_LIVE, PublicCropChangeProposal.STATUS_REVERTED,
            ),
        ).exists())
        # One notification per proposal, never the grouped summary.
        notifications = Notification.objects.filter(recipient=self.moderator)
        self.assertEqual(
            list(notifications.values_list('notification_type', flat=True)),
            [Notification.TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_SUBMITTED],
        )

    def test_a_missing_value_is_queued_and_trust_routes_as_before(self) -> None:
        local = self._local_spinach(linked=True, sowing_depth_m=0.02, sowing_depth_max_m=0.03)

        ordinary = self._push(self._client(self.ordinary), local, ['sowing_depth_m'])

        self.assertEqual(ordinary.status_code, status.HTTP_200_OK, ordinary.data)
        self.assertEqual(ordinary.data['operation'], 'pending_moderation')
        self.general.refresh_from_db()
        self.assertIsNone(self.general.sowing_depth_m)
        # An established account keeps its pre-#2419 direct edit, recorded nowhere.
        trusted = self._push(self._client(self.trusted), local, ['sowing_depth_m'])
        self.assertEqual(trusted.status_code, status.HTTP_200_OK, trusted.data)
        self.general.refresh_from_db()
        self.assertAlmostEqual(self.general.sowing_depth_m, 0.02)
        self.assertFalse(PublicCropChangeProposal.objects.filter(
            status=PublicCropChangeProposal.STATUS_LIVE,
        ).exists())
        self.assertFalse(Notification.objects.filter(
            notification_type=Notification.TYPE_CROP_LIBRARY_MODERATION_SUMMARY,
        ).exists())

    def test_a_restriction_recorded_earlier_only_queues(self) -> None:
        AccountTrustProfile.objects.create(
            user=self.ordinary, trust_level=AccountTrustProfile.TRUST_CONTRIBUTIONS_DISABLED,
        )
        local = self._local_spinach(linked=True, row_spacing_m=0.3)

        response = self._push(self._client(self.ordinary), local, ['row_spacing_m'])

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['operation'], 'pending_moderation')

    def test_moderator_endpoints_do_not_exist_and_no_trust_is_recorded(self) -> None:
        moderator = self._client(self.moderator)
        body = {'level': 'established', 'reason': 'Reliable data'}
        requests = [
            moderator.get(f'{API}/public-crops/live-contributions/'),
            moderator.post(f'{API}/public-crops/live-contributions/mark-seen/', {'ids': [1]},
                           format='json'),
            moderator.get(f'{API}/public-crops/live-contributions/1/revert-preview/'),
            moderator.post(f'{API}/public-crops/live-contributions/1/revert/',
                           {'expected_version': 1}, format='json'),
            moderator.get(f'{API}/public-crops/contribution-stats/'),
            moderator.get(f'{API}/public-crops/contribution-policy/'),
            moderator.post(f'{API}/public-crops/contribution-policy/',
                           {'direct_publication_enabled': False, 'reason': 'Spam'}, format='json'),
            moderator.get(f'{API}/public-crops/contributor-trust/'),
            moderator.get(f'{API}/public-crops/contributor-trust/{self.ordinary.pk}/'),
            moderator.post(f'{API}/public-crops/contributor-trust/{self.ordinary.pk}/', body,
                           format='json'),
        ]

        for response in requests:
            with self.subTest(path=response.request['PATH_INFO']):
                self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        self.assertFalse(AccountTrustTransition.objects.exists())
        self.assertFalse(CropLibraryPublicationSwitchEvent.objects.exists())
        self.assertEqual(resolve_trust_level(self.ordinary), AccountTrustProfile.TRUST_NEW)
        with self.assertRaises(TrustChangeError):
            set_contributor_trust(
                subject=self.ordinary, level='established', actor=self.moderator, reason='Direct',
            )
        self.assertFalse(AccountTrustTransition.objects.exists())

    def test_the_account_payload_tells_the_frontend_it_is_inactive(self) -> None:
        response = self._client(self.moderator).get(f'{API}/auth/me/')
        self.assertFalse(response.data['crop_library_contributor_trust_enabled'])
        with override_settings(CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED=True):
            response = self._client(self.moderator).get(f'{API}/auth/me/')
        self.assertTrue(response.data['crop_library_contributor_trust_enabled'])
