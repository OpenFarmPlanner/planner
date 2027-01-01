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
from crops.models import CropSpecies, CropSpeciesTranslation, PlantFamily
from crops.permissions import grant_public_library_moderator_access
from farm.models import (
    Crop,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropRevision,
)
from farm.services.public_crops import (
    PUBLIC_CROP_EDITABLE_FIELDS,
    ensure_public_crop_revision,
    update_public_crop_directly,
    validate_contributed_values,
)
from notifications.models import Notification

GROWTH_FIELD = 'growth_duration_pre_cultivation_days'
SOWN_GROWTH_FIELD = 'growth_duration_direct_sowing_days'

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
            if 'growth_duration_days' in values:
                values['growth_duration_direct_sowing_days'] = values.pop('growth_duration_days')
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
        self.assertEqual(reasons['growth_duration_direct_sowing_days'], 'overrides_inherited')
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
            ['thousand_kernel_weight_g', 'growth_duration_direct_sowing_days'],
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.general.refresh_from_db()
        self.assertAlmostEqual(self.general.thousand_kernel_weight_g, 9.5)
        self.assertEqual(self.general.growth_duration_days, 45)
        self.assertEqual(self._pending(self.general).proposed_data, {SOWN_GROWTH_FIELD: 60})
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
        other_project = Project.objects.create(name='Other farm', slug='other-farm-removal')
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
                # Once another project relies on the entry, removing a value is reviewed (#2578).
                Crop.objects.create(
                    project=other_project, name='Spinat', variety=variety_name,
                    crop_species=self.species, source_public_crop=entry,
                    source_public_version=entry.version,
                )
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

    def test_a_stale_dialog_cannot_replace_a_newer_reason(self) -> None:
        moderator = self._client(self.moderator)
        url = f'{API}/public-crops/contributor-trust/{self.ordinary.pk}/'
        empty = moderator.get(url)
        self.assertIsNone(empty.data['current_decision_id'])
        decided = moderator.post(url, {
            'level': 'review_required', 'reason': 'First', 'expected_level': 'new',
            'expected_decision_id': None,
        }, format='json')
        loaded = decided.data['current_decision_id']
        self.assertEqual(
            loaded, AccountTrustTransition.objects.get(subject=self.ordinary).pk,
        )
        replaced = moderator.post(url, {
            'level': 'review_required', 'reason': 'Second', 'expected_level': 'review_required',
            'expected_decision_id': loaded,
        }, format='json')
        self.assertEqual(replaced.status_code, status.HTTP_200_OK, replaced.data)
        self.assertNotEqual(replaced.data['current_decision_id'], loaded)

        stale = moderator.post(url, {
            'level': 'review_required', 'reason': 'Third', 'expected_level': 'review_required',
            'expected_decision_id': loaded,
        }, format='json')

        self.assertEqual(stale.status_code, status.HTTP_409_CONFLICT, stale.data)
        self.assertEqual(stale.data['code'], 'trust_decision_changed')
        self.assertEqual(
            list(AccountTrustTransition.objects.order_by('id').values_list('reason', flat=True)),
            ['First', 'Second'],
        )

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
        self.assertEqual(row['growth_duration_types'], ['direct_sowing'])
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
            self._client(self.trusted), local, ['growth_duration_direct_sowing_days'],
            proposed_provenance={SOWN_GROWTH_FIELD: {'sources': [SOURCE], 'scope': 'Trial'}},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.general.refresh_from_db()
        self.assertIn('growth_duration_direct_sowing_days', self.general.field_provenance)
        live_id = response.data['contribution']['live_contribution']

        reverted = self._client(self.moderator).post(
            f'{API}/public-crops/live-contributions/{live_id}/revert/',
            {'expected_version': self.general.version}, format='json',
        )

        self.assertEqual(reverted.status_code, status.HTTP_200_OK, reverted.data)
        self.general.refresh_from_db()
        self.assertEqual(self.general.growth_duration_days, 45)
        self.assertNotIn('growth_duration_direct_sowing_days', self.general.field_provenance)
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

    def test_new_general_entry_and_own_unused_edit_queue_as_before_when_inactive(self) -> None:
        species = CropSpecies.objects.create(
            name='Pastinake Inactive', name_normalized='pastinake-inactive',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        local = Crop.objects.create(
            project=self.project, name='Pastinake Inactive', variety='', crop_species=species,
            cultivation_types=['direct_sowing'], cultivation_type='direct_sowing',
            growth_duration_days=120, harvest_duration_days=40,
        )
        client = self._client(self.ordinary)

        publish = client.post(f'{API}/crops/{local.id}/publish-public/', {
            'crop_species_id': species.id, 'original_language_code': 'de',
            'publish_as_general': True, 'accepted_public_library_terms': True,
        }, format='json')
        self.assertEqual(publish.status_code, status.HTTP_202_ACCEPTED, publish.data)
        self.assertEqual(publish.data['operation'], 'pending_moderation')
        self.assertFalse(
            PublicCrop.objects.filter(
                crop_species=species, status=PublicCrop.STATUS_PUBLISHED,
            ).exists(),
        )

        # Even on an own published entry, flag-off queues edits as before and emits no live reason.
        own_entry = PublicCrop.objects.create(
            name='Pastinake', variety='', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=species, original_language_code='de', created_by=self.ordinary,
            version=1, growth_duration_days=120, cultivation_types=['direct_sowing'],
            cultivation_type='direct_sowing',
        )
        ensure_public_crop_revision(own_entry)
        Crop.objects.filter(pk=local.pk).update(
            source_public_crop=own_entry, source_public_version=own_entry.version,
            growth_duration_direct_sowing_days=135,
        )
        preview = client.get(
            f'{API}/crops/{local.id}/public-sync/', {'public_crop_id': own_entry.id},
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        by_field = {row['field']: row for row in preview.data['changes']}
        self.assertIsNone(by_field['growth_duration_direct_sowing_days']['push_live_reason'])
        sync = client.post(f'{API}/crops/{local.id}/public-sync/', {
            'public_crop_id': own_entry.id, 'base_version': own_entry.version,
            'pull_fields': [], 'push_fields': ['growth_duration_direct_sowing_days'],
        }, format='json')
        self.assertEqual(sync.status_code, status.HTTP_200_OK, sync.data)
        self.assertEqual(sync.data['operation'], 'pending_moderation')
        own_entry.refresh_from_db()
        self.assertEqual(own_entry.growth_duration_days, 120)


class DirectGeneralAndOwnUnusedEntryTests(LiveContributionTestBase):
    """Direct new general entries and own unused entry edits (#2578)."""

    def _fresh_species(
        self, slug: str, *, status_value: str = CropSpecies.STATUS_PUBLISHED,
    ) -> CropSpecies:
        return CropSpecies.objects.create(
            name=f'Pastinake {slug}',
            name_normalized=f'pastinake-{slug}',
            status=status_value,
        )

    def _local_crop(
        self,
        species: CropSpecies,
        *,
        variety: str = '',
        project: Project | None = None,
        **values: Any,
    ) -> Crop:
        defaults: dict[str, Any] = {
            'project': project or self.project,
            'name': species.name,
            'variety': variety,
            'crop_species': species,
            'cultivation_types': ['direct_sowing'],
            'cultivation_type': 'direct_sowing',
            'growth_duration_days': 120,
            'harvest_duration_days': 45,
            'sowing_depth_m': 0.02,
            'sowing_depth_max_m': 0.03,
            'notes': 'Parsnip notes',
        }
        defaults.update(values)
        return Crop.objects.create(**defaults)

    def _publish_species(
        self,
        client: APIClient,
        crop: Crop,
        species: CropSpecies,
        *,
        as_general: bool,
        **extra: Any,
    ):
        return client.post(f'{API}/crops/{crop.id}/publish-public/', {
            'crop_species_id': species.id,
            'original_language_code': 'de',
            'publish_as_general': as_general,
            'accepted_public_library_terms': True,
            **extra,
        }, format='json')

    def _sync_entry(
        self, client: APIClient, crop: Crop, entry: PublicCrop, fields: list[str], **extra: Any,
    ):
        entry.refresh_from_db()
        return client.post(f'{API}/crops/{crop.id}/public-sync/', {
            'public_crop_id': entry.id,
            'base_version': entry.version,
            'pull_fields': [],
            'push_fields': fields,
            **extra,
        }, format='json')

    def _publish_own_general(
        self, user: Any, slug: str, **crop_values: Any,
    ) -> tuple[Crop, PublicCrop]:
        species = self._fresh_species(slug)
        local = self._local_crop(
            species,
            cultivation_types=[],
            cultivation_type='',
            notes='',
            **crop_values,
        )
        response = self._publish_species(self._client(user), local, species, as_general=True)
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        entry = PublicCrop.objects.get(crop_species=species, variety='')
        local.refresh_from_db()
        return local, entry

    def test_ordinary_publishes_new_general_entry_directly_with_paired_proposal(self) -> None:
        species = self._fresh_species('ordinary-general')
        local = self._local_crop(species, life_cycle='annual')

        response = self._publish_species(
            self._client(self.ordinary), local, species, as_general=True,
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        entry = PublicCrop.objects.get(crop_species=species, variety='')
        self.assertEqual(entry.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(entry.growth_duration_days, 120)
        self.assertEqual(entry.harvest_duration_days, 45)
        self.assertAlmostEqual(entry.sowing_depth_m, 0.02)
        # Non-low-risk groups wait in one paired proposal instead of going live.
        self.assertEqual(entry.notes, '')
        self.assertEqual(entry.cultivation_types, [])
        self.assertEqual(entry.life_cycle, '')
        [live] = self._live(entry)
        pending = self._pending(entry)
        self.assertIsNotNone(pending)
        self.assertEqual(live.kind, PublicCropChangeProposal.KIND_NEW_PUBLISH)
        self.assertEqual(live.paired_contribution_id, pending.pk)
        self.assertEqual(pending.paired_contribution_id, live.pk)
        self.assertEqual(pending.proposed_data['notes'], 'Parsnip notes')
        self.assertEqual(pending.proposed_data['cultivation_types'], ['direct_sowing'])
        self.assertEqual(pending.proposed_data['life_cycle'], 'annual')
        pending_reasons = {
            group['group']: group['reason']
            for group in response.data['contribution']['pending_groups']
        }
        self.assertEqual(pending_reasons['notes'], 'risky_group')
        self.assertEqual(pending_reasons['cultivation'], 'cultivation_methods')
        self.assertEqual(pending_reasons['life_cycle'], 'risky_group')

    def test_trusted_publishes_new_general_entry_completely_live(self) -> None:
        species = self._fresh_species('trusted-general')
        local = self._local_crop(species, life_cycle='annual')

        response = self._publish_species(
            self._client(self.trusted), local, species, as_general=True,
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        entry = PublicCrop.objects.get(crop_species=species, variety='')
        self.assertEqual(entry.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(entry.growth_duration_days, 120)
        self.assertEqual(entry.notes, 'Parsnip notes')
        self.assertEqual(entry.cultivation_types, ['direct_sowing'])
        self.assertIsNone(self._pending(entry))
        self.assertEqual(len(self._live(entry)), 1)

    def test_proposed_species_stays_reviewed_as_a_whole_for_ordinary_and_trusted(self) -> None:
        for user in (self.ordinary, self.trusted):
            with self.subTest(user=user.username):
                species = self._fresh_species(
                    f'proposed-{user.username}', status_value=CropSpecies.STATUS_PROPOSED,
                )
                local = self._local_crop(
                    species, notes='', cultivation_types=[], cultivation_type='',
                )

                response = self._publish_species(
                    self._client(user), local, species, as_general=True,
                )

                self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
                self.assertEqual(
                    response.data['contribution']['whole_review_reason'], 'species_pending',
                )
                entry = PublicCrop.objects.get(crop_species=species, variety='')
                self.assertEqual(entry.status, PublicCrop.STATUS_DRAFT)

    def test_pending_general_duplicate_and_ambiguous_identity_stay_reviewed(self) -> None:
        species = self._fresh_species('pending-dup')
        draft = PublicCrop.objects.create(
            name=species.name, variety='', status=PublicCrop.STATUS_DRAFT,
            crop_species=species, created_by=self.trusted,
        )
        PublicCropChangeProposal.objects.create(
            public_crop=draft, kind=PublicCropChangeProposal.KIND_NEW_PUBLISH,
            status=PublicCropChangeProposal.STATUS_PENDING, summary='Pending general',
            proposed_data={}, proposed_by=self.trusted,
        )
        local = self._local_crop(species, notes='', cultivation_types=[], cultivation_type='')

        dup_response = self._publish_species(
            self._client(self.ordinary), local, species, as_general=True,
        )
        self.assertEqual(dup_response.status_code, status.HTTP_202_ACCEPTED, dup_response.data)
        self.assertEqual(
            dup_response.data['contribution']['whole_review_reason'], 'possible_duplicate',
        )

        # Publishing a variety when a pending general draft already exists also stays reviewed.
        variety = self._local_crop(
            species, variety='Halblange', notes='', cultivation_types=[], cultivation_type='',
        )
        var_response = self._publish_species(
            self._client(self.ordinary), variety, species, as_general=False,
        )
        self.assertEqual(var_response.status_code, status.HTTP_202_ACCEPTED, var_response.data)
        self.assertEqual(
            var_response.data['contribution']['whole_review_reason'], 'possible_duplicate',
        )

    def test_new_variety_published_with_new_general_entry_routes_under_it(self) -> None:
        species = self._fresh_species('variety-with-general')
        parent = self._local_crop(
            species, growth_duration_days=120, harvest_duration_days=45, notes='General note',
        )
        variety = self._local_crop(
            species, variety='Halblange', growth_duration_days=135, harvest_duration_days=45,
            sowing_depth_m=0.02, sowing_depth_max_m=0.03,
            thousand_kernel_weight_g=4.5, notes='Variety note',
        )

        response = self._publish_species(
            self._client(self.ordinary), variety, species, as_general=False,
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        general_entry = PublicCrop.objects.get(crop_species=species, variety='')
        variety_entry = PublicCrop.objects.get(crop_species=species, variety='Halblange')
        self.assertEqual(general_entry.status, PublicCrop.STATUS_PUBLISHED)
        self.assertEqual(general_entry.growth_duration_days, 120)
        self.assertEqual(general_entry.notes, '')
        self.assertEqual(self._pending(general_entry).proposed_data['notes'], 'General note')
        self.assertEqual(variety_entry.status, PublicCrop.STATUS_PUBLISHED)
        # Missing low-risk value on the variety goes live; override of the new
        # general entry's growth duration and variety notes wait in one proposal.
        self.assertAlmostEqual(variety_entry.thousand_kernel_weight_g, 4.5)
        self.assertIsNone(variety_entry.growth_duration_days)
        self.assertEqual(variety_entry.notes, '')
        pending_reasons = {
            group['group']: group['reason']
            for group in response.data['contribution']['pending_groups']
        }
        self.assertEqual(pending_reasons[SOWN_GROWTH_FIELD], 'overrides_inherited')
        self.assertEqual(pending_reasons['notes'], 'risky_group')
        parent.refresh_from_db()
        self.assertEqual(parent.source_public_crop_id, general_entry.pk)
        self.assertEqual(len(self._live(general_entry)), 1)
        self.assertEqual(len(self._live(variety_entry)), 1)

    def test_copublished_general_and_variety_publish_live_together(self) -> None:
        species = self._fresh_species('copublish')
        parent = self._local_crop(
            species, notes='', cultivation_types=[], cultivation_type='',
            growth_duration_days=110, harvest_duration_days=30,
        )
        variety = self._local_crop(
            species, variety='Tender', notes='', cultivation_types=[], cultivation_type='',
            growth_duration_days=110, harvest_duration_days=30, thousand_kernel_weight_g=4.2,
        )

        response = self._publish_species(
            self._client(self.ordinary), parent, species, as_general=True,
            varieties=[{
                'crop_id': variety.id,
                'expected_updated_at': variety.updated_at.isoformat(),
                'public_crop_id': None,
            }],
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(response.data['varieties']['published'], 1)
        self.assertEqual(response.data['varieties']['pending_moderation'], 0)
        variety_entry = PublicCrop.objects.get(crop_species=species, variety='Tender')
        self.assertEqual(variety_entry.status, PublicCrop.STATUS_PUBLISHED)
        self.assertAlmostEqual(float(variety_entry.thousand_kernel_weight_g), 4.2)

    def test_own_unused_entry_changes_and_removals_apply_live_and_appear_in_feed(self) -> None:
        local, entry = self._publish_own_general(self.ordinary, 'own-unused')
        client = self._client(self.ordinary)

        # Sync preview reports live routing with reason own_unused_entry.
        Crop.objects.filter(pk=local.pk).update(growth_duration_pre_cultivation_days=130)
        preview = client.get(
            f'{API}/crops/{local.id}/public-sync/', {'public_crop_id': entry.id},
        )
        self.assertEqual(preview.status_code, status.HTTP_200_OK, preview.data)
        by_field = {row['field']: row for row in preview.data['changes']}
        self.assertFalse(by_field[GROWTH_FIELD]['requires_review_for_push'])
        self.assertEqual(by_field[GROWTH_FIELD]['push_live_reason'], 'own_unused_entry')

        # Changing growth_duration_days via sync goes live and records a live contribution.
        sync = self._sync_entry(client, local, entry, ['growth_duration_pre_cultivation_days'])
        self.assertEqual(sync.status_code, status.HTTP_200_OK, sync.data)
        self.assertEqual(sync.data['operation'], 'synced')
        entry.refresh_from_db()
        self.assertEqual(entry.growth_duration_days, 130)
        self.assertEqual(
            sync.data['contribution']['live_groups'][0]['reason'], 'own_unused_entry',
        )
        live_edit_id = sync.data['contribution']['live_contribution']
        self.assertIsNotNone(live_edit_id)

        # Removing sowing_depth on own unused entry via renewed publish also goes live.
        Crop.objects.filter(pk=local.pk).update(sowing_depth_m=None, sowing_depth_max_m=None)
        republish = self._publish_species(client, local, entry.crop_species, as_general=True)
        self.assertEqual(republish.status_code, status.HTTP_200_OK, republish.data)
        entry.refresh_from_db()
        self.assertIsNone(entry.sowing_depth_m)
        self.assertEqual(
            republish.data['contribution']['live_groups'][0]['reason'], 'own_unused_entry',
        )

        # Moderator sees live entries in feed, summary notification and can revert cleanly.
        moderator = self._client(self.moderator)
        feed = moderator.get(f'{API}/public-crops/live-contributions/', {'seen': 'unseen'})
        feed_ids = [row['id'] for row in feed.data['results']]
        self.assertIn(live_edit_id, feed_ids)
        summary = Notification.objects.get(
            recipient=self.moderator,
            notification_type=Notification.TYPE_CROP_LIBRARY_MODERATION_SUMMARY,
        )
        self.assertGreaterEqual(summary.context['unseen_live'], 2)

        revert = moderator.post(
            f'{API}/public-crops/live-contributions/{live_edit_id}/revert/',
            {'expected_version': entry.version}, format='json',
        )
        self.assertEqual(revert.status_code, status.HTTP_200_OK, revert.data)
        entry.refresh_from_db()
        self.assertEqual(entry.growth_duration_days, 120)

    def test_own_unused_bypass_attempts_stay_reviewed(self) -> None:
        from farm.services.public_crop_contribution_policy import (
            TIER_ORDINARY,
            TIER_TRUSTED,
            ContributionPolicy,
            route_entry_edit,
        )

        # 1. Publish minimal general entry, then attempt to fill reviewed groups as owner.
        local, entry = self._publish_own_general(self.ordinary, 'bypass-check')
        client = self._client(self.ordinary)
        Crop.objects.filter(pk=local.pk).update(
            notes='Promotional text',
            cultivation_types=['direct_sowing'],
            cultivation_type='direct_sowing',
            expected_yield=3.5,
            harvest_method='weight',
            thousand_kernel_weight_g=5.0,
        )

        response = self._sync_entry(
            client, local, entry,
            ['notes', 'cultivation_types', 'expected_yield', 'thousand_kernel_weight_g'],
            proposed_provenance={'thousand_kernel_weight_g': {'sources': [SOURCE], 'scope': ''}},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertEqual(response.data['operation'], 'pending_moderation')
        entry.refresh_from_db()
        self.assertEqual(entry.notes, '')
        self.assertEqual(entry.cultivation_types, [])
        self.assertIsNone(entry.expected_yield)
        # Under #2579, citing a source never changes routing: the low-risk group
        # publishes live and carries its unreviewed community source.
        self.assertAlmostEqual(float(entry.thousand_kernel_weight_g), 5.0)
        tkw_prov = entry.field_provenance['thousand_kernel_weight_g']
        self.assertEqual(tkw_prov['status'], 'community')
        self.assertFalse(tkw_prov['protected'])
        self.assertEqual(tkw_prov['sources'][0]['title'], SOURCE['title'])
        pending_reasons = {
            group['group']: group['reason']
            for group in response.data['contribution']['pending_groups']
        }
        self.assertEqual(pending_reasons['notes'], 'risky_group')
        self.assertEqual(pending_reasons['cultivation'], 'cultivation_methods')
        self.assertEqual(pending_reasons['expected_yield'], 'risky_group')
        self.assertNotIn('thousand_kernel_weight_g', pending_reasons)

        # 2. Protected inherited group (spinach germination) and identity change stay reviewed
        #    on an own unused variety for both ordinary and trusted contributors.
        for user, tier in ((self.ordinary, TIER_ORDINARY), (self.trusted, TIER_TRUSTED)):
            with self.subTest(user=user.username):
                variety_name = f'ProtectedOwn {user.username}'
                variety = self._local_spinach(
                    variety=variety_name, sowing_depth_m=0.02, sowing_depth_max_m=0.03,
                )
                user_client = self._client(user)
                self.assertEqual(self._publish(user_client, variety).status_code, 201)
                var_entry = PublicCrop.objects.get(variety=variety_name)
                Crop.objects.filter(pk=variety.pk).update(
                    germination_temperature_optimal_min_c=16.0,
                    germination_temperature_optimal_max_c=24.0,
                )
                protected_push = self._sync_entry(
                    user_client,
                    variety,
                    var_entry,
                    [
                        'germination_temperature_optimal_min_c',
                        'germination_temperature_optimal_max_c',
                    ],
                )
                self.assertEqual(protected_push.data['operation'], 'pending_moderation')
                self.assertEqual(
                    protected_push.data['contribution']['pending_groups'][0]['reason'], 'protected',
                )
                var_entry.refresh_from_db()
                self.assertEqual(var_entry.germination_temperature_optimal_min_c, 10.0)
                identity_routing = route_entry_edit(
                    ContributionPolicy(tier=tier, user=user),
                    public_crop=var_entry,
                    species_entry=self.general,
                    changes={'variety': f'{variety_name} Renamed'},
                )
                self.assertEqual(identity_routing.live_groups, [])
                self.assertEqual(identity_routing.routes[0].reason, 'identity')

    def test_each_used_by_someone_else_condition_switches_back_to_normal_routing(self) -> None:
        other_user = self._user('live-other', 'Other Grower')
        other_project = Project.objects.create(name='Other farm', slug='other-farm-used')
        ProjectMembership.objects.create(
            project=other_project, user=other_user, role=ProjectMembership.ROLE_ADMIN,
        )
        # Condition 1: crop in a project the contributor is not a member of links the entry.
        local, entry = self._publish_own_general(self.ordinary, 'used-linked')
        # A second project the contributor IS a member of does NOT make the entry used.
        own_second_project = Project.objects.create(name='Second farm', slug='own-second-farm')
        ProjectMembership.objects.create(
            project=own_second_project, user=self.ordinary, role=ProjectMembership.ROLE_ADMIN,
        )
        Crop.objects.create(
            project=own_second_project, name=entry.name, variety='',
            crop_species=entry.crop_species, source_public_crop=entry,
            source_public_version=entry.version,
        )
        Crop.objects.filter(pk=local.pk).update(growth_duration_pre_cultivation_days=125)
        still_live = self._sync_entry(
            self._client(self.ordinary), local, entry, ['growth_duration_days'],
        )
        self.assertEqual(still_live.data['operation'], 'synced')
        # Now another project (not a member) links it -> switches back to review.
        Crop.objects.create(
            project=other_project, name=entry.name, variety='',
            crop_species=entry.crop_species, source_public_crop=entry,
            source_public_version=entry.version,
        )
        Crop.objects.filter(pk=local.pk).update(growth_duration_pre_cultivation_days=140)
        linked_push = self._sync_entry(
            self._client(self.ordinary), local, entry, ['growth_duration_days'],
        )
        self.assertEqual(linked_push.data['operation'], 'pending_moderation')
        self.assertEqual(
            linked_push.data['contribution']['pending_groups'][0]['reason'],
            'changes_existing_value',
        )

        # Condition 2a: another account has a revision on the entry.
        local_rev, entry_rev = self._publish_own_general(self.ordinary, 'used-revision')
        PublicCropRevision.objects.create(
            public_crop=entry_rev, version=entry_rev.version + 1,
            action=PublicCropRevision.ACTION_UPDATED, snapshot={}, created_by=other_user,
        )
        Crop.objects.filter(pk=local_rev.pk).update(growth_duration_pre_cultivation_days=140)
        rev_push = self._sync_entry(
            self._client(self.ordinary), local_rev, entry_rev, ['growth_duration_days'],
        )
        self.assertEqual(rev_push.data['operation'], 'pending_moderation')

        # Condition 2b: another account has an approved proposal on the entry.
        local_prop, entry_prop = self._publish_own_general(self.ordinary, 'used-proposal')
        PublicCropChangeProposal.objects.create(
            public_crop=entry_prop, kind=PublicCropChangeProposal.KIND_EDIT,
            status=PublicCropChangeProposal.STATUS_APPROVED, summary='Approved',
            proposed_data={'harvest_duration_days': 50}, proposed_by=other_user,
        )
        Crop.objects.filter(pk=local_prop.pk).update(growth_duration_pre_cultivation_days=140)
        prop_push = self._sync_entry(
            self._client(self.ordinary), local_prop, entry_prop, ['growth_duration_days'],
        )
        self.assertEqual(prop_push.data['operation'], 'pending_moderation')

        # Condition 3: a field group has reviewed or curated provenance.
        local_prov, entry_prov = self._publish_own_general(self.ordinary, 'used-provenance')
        PublicCrop.objects.filter(pk=entry_prov.pk).update(
            field_provenance={'harvest_duration_days': {'status': 'reviewed', 'protected': False}},
        )
        Crop.objects.filter(pk=local_prov.pk).update(growth_duration_pre_cultivation_days=140)
        prov_push = self._sync_entry(
            self._client(self.ordinary), local_prov, entry_prov, ['growth_duration_days'],
        )
        self.assertEqual(prov_push.data['operation'], 'pending_moderation')

        # Condition 4: for a general entry, a published variety from another account inherits it.
        local_var, entry_var = self._publish_own_general(self.ordinary, 'used-variety')
        # Own published variety does NOT disable own-unused.
        PublicCrop.objects.create(
            name=entry_var.name, variety='OwnVar', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=entry_var.crop_species, created_by=self.ordinary,
        )
        Crop.objects.filter(pk=local_var.pk).update(growth_duration_pre_cultivation_days=126)
        own_var_push = self._sync_entry(
            self._client(self.ordinary), local_var, entry_var, ['growth_duration_days'],
        )
        self.assertEqual(own_var_push.data['operation'], 'synced')
        # Another account's published variety switches it back to review.
        PublicCrop.objects.create(
            name=entry_var.name, variety='OtherVar', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=entry_var.crop_species, created_by=other_user,
        )
        Crop.objects.filter(pk=local_var.pk).update(growth_duration_pre_cultivation_days=140)
        other_var_push = self._sync_entry(
            self._client(self.ordinary), local_var, entry_var, ['growth_duration_days'],
        )
        self.assertEqual(other_var_push.data['operation'], 'pending_moderation')

    def test_restrictions_tokens_agents_and_emergency_switch_override_own_unused_and_new_general(
        self,
    ) -> None:
        local, entry = self._publish_own_general(self.ordinary, 'restricted-own')
        Crop.objects.filter(pk=local.pk).update(growth_duration_pre_cultivation_days=145)

        # API token stays reviewed even on own unused entry (renewed publish-public).
        _token, raw = ProjectApiToken.create_token(
            user=self.ordinary, project=self.project, name='OwnToken',
            scope=ProjectApiToken.SCOPE_WRITE,
        )
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw}')
        token_res = self._publish_species(
            token_client, local, entry.crop_species, as_general=True,
        )
        self.assertEqual(token_res.status_code, status.HTTP_202_ACCEPTED, token_res.data)
        self.assertEqual(token_res.data['contribution']['whole_review_reason'], 'api_token')
        PublicCropChangeProposal.objects.filter(
            public_crop=entry, status=PublicCropChangeProposal.STATUS_PENDING,
        ).delete()

        # Declared agent stays reviewed even on own unused entry.
        agent_client = self._client(self.ordinary, HTTP_X_CLIENT_DECLARED_TYPE='agent')
        agent_res = self._sync_entry(agent_client, local, entry, ['growth_duration_days'])
        self.assertEqual(agent_res.data['operation'], 'pending_moderation')
        self.assertEqual(agent_res.data['contribution']['whole_review_reason'], 'declared_agent')
        PublicCropChangeProposal.objects.filter(
            public_crop=entry, status=PublicCropChangeProposal.STATUS_PENDING,
        ).delete()

        # Emergency switch pauses ordinary new general entry and own unused edits.
        self._client(self.moderator).post(f'{API}/public-crops/contribution-policy/', {
            'direct_publication_enabled': False, 'reason': 'Pause', 'expected_enabled': True,
        }, format='json')
        paused_edit = self._sync_entry(
            self._client(self.ordinary), local, entry, ['growth_duration_days'],
        )
        self.assertEqual(
            paused_edit.data['contribution']['whole_review_reason'], 'direct_publication_paused',
        )
        paused_species = self._fresh_species('paused-general')
        paused_local = self._local_crop(
            paused_species, notes='', cultivation_types=[], cultivation_type='',
        )
        paused_new = self._publish_species(
            self._client(self.ordinary), paused_local, paused_species, as_general=True,
        )
        self.assertEqual(paused_new.status_code, status.HTTP_202_ACCEPTED, paused_new.data)
        self.assertEqual(
            paused_new.data['contribution']['whole_review_reason'], 'direct_publication_paused',
        )
        self._client(self.moderator).post(f'{API}/public-crops/contribution-policy/', {
            'direct_publication_enabled': True, 'reason': 'Resume', 'expected_enabled': False,
        }, format='json')

        # review_required and contributions_disabled still apply on own unused entry.
        self._set_trust(self.ordinary, 'review_required')
        rr = self._sync_entry(self._client(self.ordinary), local, entry, ['growth_duration_days'])
        self.assertEqual(
            rr.data['contribution']['whole_review_reason'], 'account_review_required',
        )
        self._set_trust(self.ordinary, 'contributions_disabled')
        disabled = self._sync_entry(
            self._client(self.ordinary), local, entry, ['growth_duration_days'],
        )
        self.assertEqual(disabled.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(disabled.data['code'], 'library_contributions_disabled')

    def test_reverting_a_live_new_general_entry_removes_it_cleanly(self) -> None:
        species = self._fresh_species('revert-general')
        local = self._local_crop(species, notes='', cultivation_types=[], cultivation_type='')
        response = self._publish_species(
            self._client(self.ordinary), local, species, as_general=True,
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        entry = PublicCrop.objects.get(crop_species=species, variety='')
        live_id = response.data['contribution']['live_contribution']

        reverted = self._client(self.moderator).post(
            f'{API}/public-crops/live-contributions/{live_id}/revert/',
            {'expected_version': entry.version}, format='json',
        )

        self.assertEqual(reverted.status_code, status.HTTP_200_OK, reverted.data)
        entry.refresh_from_db()
        self.assertEqual(entry.status, PublicCrop.STATUS_REMOVED)
        self.assertEqual(entry.removal_reason, PublicCrop.REMOVAL_REASON_CONTRIBUTION_REVERTED)

    def test_standalone_variety_with_generated_general_reviews_sourced_group(self) -> None:
        species = self._fresh_species('sourced-generated-general')
        variety = self._local_crop(
            species,
            variety='SourcedVar',
            notes='',
            cultivation_types=[],
            cultivation_type='',
            growth_duration_days=125,
            harvest_duration_days=40,
        )

        response = self._publish_species(
            self._client(self.ordinary),
            variety,
            species,
            as_general=False,
            proposed_provenance={GROWTH_FIELD: {'sources': [SOURCE], 'scope': ''}},
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        general_entry = PublicCrop.objects.get(crop_species=species, variety='')
        variety_entry = PublicCrop.objects.get(crop_species=species, variety='SourcedVar')
        # Under #2579, citing a source never forces a live group into moderation:
        # growth_duration_days publishes live on the generated general entry with
        # its unreviewed community provenance intact.
        self.assertEqual(general_entry.growth_duration_days, 125)
        self.assertEqual(general_entry.harvest_duration_days, 40)
        self.assertIsNone(self._pending(general_entry))
        general_prov = general_entry.field_provenance['growth_duration_pre_cultivation_days']
        self.assertEqual(general_prov['status'], 'community')
        self.assertFalse(general_prov['protected'])
        self.assertEqual(general_prov['sources'][0]['title'], SOURCE['title'])
        self.assertEqual(variety_entry.growth_duration_days, 125)

    def test_variety_publish_surfaces_generated_general_pending_proposal(self) -> None:
        species = self._fresh_species('general-only-pending')
        self._local_crop(
            species,
            growth_duration_days=120,
            harvest_duration_days=45,
            cultivation_types=[],
            cultivation_type='',
            notes='General-only review note',
        )
        # Variety itself carries only low-risk values (no variety-level pending groups).
        variety = self._local_crop(
            species,
            variety='CleanVar',
            growth_duration_days=120,
            harvest_duration_days=45,
            cultivation_types=[],
            cultivation_type='',
            notes='',
            thousand_kernel_weight_g=4.1,
        )

        response = self._publish_species(
            self._client(self.ordinary), variety, species, as_general=False,
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        general_entry = PublicCrop.objects.get(crop_species=species, variety='')
        variety_entry = PublicCrop.objects.get(crop_species=species, variety='CleanVar')
        pending_general = self._pending(general_entry)
        self.assertIsNotNone(pending_general)
        self.assertIsNone(self._pending(variety_entry))
        self.assertEqual(response.data['change_proposal']['id'], pending_general.pk)
        self.assertTrue(response.data['contribution']['live_groups'])
        pending_reasons = {
            group['group']: group['reason']
            for group in response.data['contribution']['pending_groups']
        }
        self.assertEqual(pending_reasons['notes'], 'risky_group')


class ContributorSourcesTests(LiveContributionTestBase):
    """End-to-end checks for contributor source citations (#2579)."""

    def _fresh_species(self, slug: str) -> CropSpecies:
        return CropSpecies.objects.create(
            name=f'Quellenkultur {slug}',
            name_normalized=f'quellenkultur-{slug}',
            status=CropSpecies.STATUS_PUBLISHED,
        )

    def _local_crop(self, species: CropSpecies, *, variety: str = '', **values: Any) -> Crop:
        defaults: dict[str, Any] = {
            'project': self.project,
            'name': species.name,
            'variety': variety,
            'crop_species': species,
            'cultivation_types': [],
            'cultivation_type': '',
            'growth_duration_days': 65,
            'harvest_duration_days': 20,
            'notes': '',
        }
        defaults.update(values)
        return Crop.objects.create(**defaults)

    def _publish_species(
        self,
        client: APIClient,
        crop: Crop,
        species: CropSpecies,
        *,
        as_general: bool,
        **extra: Any,
    ):
        return client.post(f'{API}/crops/{crop.id}/publish-public/', {
            'crop_species_id': species.id,
            'original_language_code': 'de',
            'publish_as_general': as_general,
            'accepted_public_library_terms': True,
            **extra,
        }, format='json')

    def test_publish_split_carries_source_on_live_and_reviewed_groups_without_changing_routing(
        self,
    ) -> None:
        species = self._fresh_species('sourced-split')
        local = self._local_crop(
            species,
            growth_duration_days=65,
            harvest_duration_days=20,
            notes='Good overwintering',
        )
        source_payload = {
            'growth_duration_pre_cultivation_days': {
                'sources': [{
                    'title': 'Own farm trial 2026',
                    'url': '',
                    'kind': 'community',
                    'note': 'Measured across three direct sowings',
                }],
                'scope': 'Lower Austria, open field',
            },
            'notes': {
                'sources': [{
                    'title': 'Seed catalogue 2026',
                    'url': 'https://example.org/catalogue',
                    'kind': 'seed_supplier',
                    'note': '',
                }],
                'scope': 'Central Europe',
            },
        }

        response = self._publish_species(
            self._client(self.ordinary), local, species, as_general=True,
            proposed_provenance=source_payload,
        )

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        entry = PublicCrop.objects.get(crop_species=species, variety='')
        # Low-risk growth_duration_days went live with unreviewed community provenance.
        self.assertEqual(entry.growth_duration_days, 65)
        live_prov = entry.field_provenance['growth_duration_pre_cultivation_days']
        self.assertEqual(live_prov['status'], 'community')
        self.assertFalse(live_prov['protected'])
        self.assertEqual(live_prov['author_id'], self.ordinary.pk)
        self.assertEqual(live_prov['author_label'], 'Fresh Grower')
        self.assertEqual(live_prov['revision'], 1)
        self.assertEqual(live_prov['scope'], 'Lower Austria, open field')
        self.assertEqual(live_prov['sources'][0]['kind'], 'community')
        self.assertEqual(live_prov['sources'][0]['note'], 'Measured across three direct sowings')

        # Risky notes stayed reviewed and carried its source in proposed_provenance.
        self.assertEqual(entry.notes, '')
        pending = self._pending(entry)
        self.assertIsNotNone(pending)
        self.assertEqual(list(pending.proposed_provenance.keys()), ['notes'])
        self.assertEqual(
            pending.proposed_provenance['notes']['sources'][0]['url'],
            'https://example.org/catalogue',
        )

        # Recent-live feed exposes the live contribution's proposed_provenance.
        feed = self._client(self.moderator).get(f'{API}/public-crops/live-contributions/')
        self.assertEqual(feed.status_code, status.HTTP_200_OK)
        live_row = next(
            row for row in feed.data['results']
            if row['public_crop']['id'] == entry.pk
        )
        self.assertIn('growth_duration_pre_cultivation_days', live_row['proposed_provenance'])
        self.assertNotIn('notes', live_row['proposed_provenance'])

        # Approving the pending proposal applies its source as community (not reviewed/protected).
        approved = self._client(self.moderator).post(
            f'{API}/public-crops/{entry.pk}/change-proposals/{pending.pk}/approve/',
            {
                'expected_version': entry.version,
                'expected_proposal_updated_at': pending.updated_at.isoformat(),
                'expected_proposal_revision': pending.revision,
            },
            format='json',
        )
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        entry.refresh_from_db()
        notes_prov = entry.field_provenance['notes']
        self.assertEqual(notes_prov['status'], 'community')
        self.assertFalse(notes_prov['protected'])
        self.assertEqual(notes_prov['author_id'], self.ordinary.pk)
        self.assertEqual(notes_prov['sources'][0]['title'], 'Seed catalogue 2026')

    def test_link_public_crop_push_persists_contributor_source_and_drops_on_unsourced_change(
        self,
    ) -> None:
        local = self._local_spinach(linked=False, thousand_kernel_weight_g=11.4)
        local.refresh_from_db()
        response = self._client(self.ordinary).post(
            f'{API}/crops/{local.pk}/link-public-crop/',
            {
                'public_crop_id': self.general.pk,
                'base_version': self.general.version,
                'expected_updated_at': local.updated_at.isoformat(),
                'pull_fields': [],
                'push_fields': ['thousand_kernel_weight_g'],
                'pin_fields': [],
                'proposed_provenance': {
                    'thousand_kernel_weight_g': {
                        'sources': [{
                            'title': 'Seed bag weight',
                            'url': '',
                            'kind': 'seed_supplier',
                            'note': 'Lot 2026-A',
                        }],
                        'scope': 'Organic seed',
                    },
                },
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.general.refresh_from_db()
        self.assertAlmostEqual(float(self.general.thousand_kernel_weight_g), 11.4)
        prov = self.general.field_provenance['thousand_kernel_weight_g']
        self.assertEqual(prov['status'], 'community')
        self.assertFalse(prov['protected'])
        self.assertEqual(prov['sources'][0]['title'], 'Seed bag weight')
        self.assertEqual(prov['sources'][0]['note'], 'Lot 2026-A')
        self.assertEqual(prov['scope'], 'Organic seed')

        # A later live value edit without a source drops the stale contributor source (#2418).
        Crop.objects.filter(pk=local.pk).update(thousand_kernel_weight_g=12.1)
        local.refresh_from_db()
        edit_response = self._push(
            self._client(self.trusted), local, ['thousand_kernel_weight_g'],
        )
        self.assertEqual(edit_response.status_code, status.HTTP_200_OK, edit_response.data)
        self.general.refresh_from_db()
        self.assertAlmostEqual(float(self.general.thousand_kernel_weight_g), 12.1)
        self.assertNotIn('thousand_kernel_weight_g', self.general.field_provenance)

    def test_sync_push_kind_only_source_reaches_the_live_feed(self) -> None:
        local = self._local_spinach(linked=True, thousand_kernel_weight_g=10.9)
        kind_only = {'sources': [{'kind': 'community'}], 'scope': ''}

        pushed = self._push(
            self._client(self.ordinary), local, ['thousand_kernel_weight_g'],
            proposed_provenance={'thousand_kernel_weight_g': kind_only},
        )

        self.assertEqual(pushed.status_code, status.HTTP_200_OK, pushed.data)
        self.general.refresh_from_db()
        stored = self.general.field_provenance['thousand_kernel_weight_g']
        self.assertEqual(stored['status'], 'community')
        source = stored['sources'][0]
        self.assertEqual((source['kind'], source['title'], source['url']), ('community', '', ''))
        feed = self._client(self.moderator).get(f'{API}/public-crops/live-contributions/')
        self.assertEqual(feed.status_code, status.HTTP_200_OK, feed.data)
        row = next(
            item for item in feed.data['results']
            if item['public_crop']['id'] == self.general.pk
            and 'thousand_kernel_weight_g' in item['proposed_provenance']
        )
        self.assertEqual(
            row['proposed_provenance']['thousand_kernel_weight_g']['sources'][0]['kind'],
            'community',
        )

    def test_link_push_link_only_source_reaches_the_live_feed(self) -> None:
        local = self._local_spinach(linked=False, thousand_kernel_weight_g=11.8)
        local.refresh_from_db()
        link_only = {'sources': [{'url': 'https://example.org/weights'}], 'scope': ''}

        response = self._client(self.ordinary).post(
            f'{API}/crops/{local.pk}/link-public-crop/',
            {
                'public_crop_id': self.general.pk,
                'base_version': self.general.version,
                'expected_updated_at': local.updated_at.isoformat(),
                'pull_fields': [],
                'push_fields': ['thousand_kernel_weight_g'],
                'pin_fields': [],
                'proposed_provenance': {'thousand_kernel_weight_g': link_only},
            },
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        feed = self._client(self.moderator).get(f'{API}/public-crops/live-contributions/')
        self.assertEqual(feed.status_code, status.HTTP_200_OK, feed.data)
        row = next(
            item for item in feed.data['results']
            if item['public_crop']['id'] == self.general.pk
            and 'thousand_kernel_weight_g' in item['proposed_provenance']
        )
        source = row['proposed_provenance']['thousand_kernel_weight_g']['sources'][0]
        self.assertEqual((source['url'], source['title']), ('https://example.org/weights', ''))

    def test_contributor_source_rejects_status_and_protected_flags_and_allows_anonymous(
        self,
    ) -> None:
        PublicProfile.objects.filter(user=self.ordinary).update(public_display_name='')
        self.ordinary.refresh_from_db()
        local = self._local_spinach(linked=True, thousand_kernel_weight_g=10.2)

        for forbidden_key, forbidden_val in (('status', 'curated'), ('protected', True)):
            with self.subTest(forbidden=forbidden_key):
                rejected = self._push(
                    self._client(self.ordinary),
                    local,
                    ['thousand_kernel_weight_g'],
                    proposed_provenance={
                        'thousand_kernel_weight_g': {
                            'sources': [SOURCE],
                            forbidden_key: forbidden_val,
                        },
                    },
                )
                self.assertEqual(rejected.status_code, status.HTTP_400_BAD_REQUEST)

        # Valid anonymous contributor source succeeds with empty author_label.
        accepted = self._push(
            self._client(self.ordinary),
            local,
            ['thousand_kernel_weight_g'],
            proposed_provenance={
                'thousand_kernel_weight_g': {
                    'sources': [SOURCE],
                    'scope': 'Greenhouse',
                },
            },
        )
        self.assertEqual(accepted.status_code, status.HTTP_200_OK, accepted.data)
        self.general.refresh_from_db()
        prov = self.general.field_provenance['thousand_kernel_weight_g']
        self.assertEqual(prov['status'], 'community')
        self.assertFalse(prov['protected'])
        self.assertEqual(prov['author_id'], self.ordinary.pk)
        self.assertEqual(prov['author_label'], '')

    def test_republishing_withdrawn_entry_preserves_contributor_source_on_unchanged_fields(
        self,
    ) -> None:
        species = self._fresh_species('withdrawn-republish')
        local = self._local_crop(
            species,
            growth_duration_days=70,
            harvest_duration_days=25,
            notes='',
        )
        client = self._client(self.trusted)
        created = self._publish_species(client, local, species, as_general=True)
        self.assertEqual(created.status_code, status.HTTP_201_CREATED, created.data)
        entry = PublicCrop.objects.get(crop_species=species, variety='')
        # Moderator marks harvest_duration_days as reviewed; growth_duration_days stays unreviewed.
        update_public_crop_directly(
            public_crop=entry,
            user=self.moderator,
            data={},
            provenance_updates={
                'harvest_duration_days': {
                    'status': 'reviewed',
                    'protected': False,
                    'sources': [{'title': 'Reviewed guide', 'url': '', 'kind': 'reference'}],
                    'scope': 'Central Europe',
                },
            },
        )
        # Withdraw own entry, then republish with unchanged values + new contributor citation.
        withdrawn = client.post(f'{API}/public-crops/{entry.pk}/remove/', {}, format='json')
        self.assertEqual(withdrawn.status_code, status.HTTP_200_OK, withdrawn.data)
        republished = self._publish_species(
            client,
            local,
            species,
            as_general=True,
            proposed_provenance={
                'growth_duration_pre_cultivation_days': {'sources': [SOURCE], 'scope': 'Farm 2026'},
                'harvest_duration_days': {'sources': [SOURCE], 'scope': 'Farm 2026'},
            },
        )
        self.assertEqual(republished.status_code, status.HTTP_200_OK, republished.data)
        entry.refresh_from_db()
        self.assertEqual(entry.status, PublicCrop.STATUS_PUBLISHED)
        # Unreviewed group gets the newly supplied contributor source.
        growth_prov = entry.field_provenance['growth_duration_pre_cultivation_days']
        self.assertEqual(growth_prov['status'], 'community')
        self.assertEqual(growth_prov['sources'][0]['title'], SOURCE['title'])
        self.assertEqual(growth_prov['scope'], 'Farm 2026')
        # Existing reviewed provenance is never overwritten on an unchanged value.
        harvest_prov = entry.field_provenance['harvest_duration_days']
        self.assertEqual(harvest_prov['status'], 'reviewed')
        self.assertEqual(harvest_prov['sources'][0]['title'], 'Reviewed guide')

    def test_moderation_queue_list_exposes_proposed_provenance(self) -> None:
        local = self._local_spinach(linked=True, notes='Queued note with citation')
        pushed = self._push(
            self._client(self.ordinary),
            local,
            ['notes'],
            proposed_provenance={'notes': {'sources': [SOURCE], 'scope': 'Field'}},
        )
        self.assertEqual(pushed.status_code, status.HTTP_200_OK, pushed.data)
        queue = self._client(self.moderator).get(f'{API}/public-crops/moderation-queue/')
        self.assertEqual(queue.status_code, status.HTTP_200_OK, queue.data)
        row = next(
            item for item in queue.data['results']
            if item['public_crop']['id'] == self.general.pk
        )
        self.assertIn('notes', row['proposed_provenance'])
        self.assertEqual(
            row['proposed_provenance']['notes']['sources'][0]['title'],
            SOURCE['title'],
        )

    def test_approving_queued_variety_propagates_provenance_to_generated_general_entry(
        self,
    ) -> None:
        species = self._fresh_species('approved-variety-general-prov')
        variety = self._local_crop(
            species,
            variety='QueuedVar',
            growth_duration_days=90,
            harvest_duration_days=30,
        )
        # Force whole-entry moderation by restricting contributor to review_required.
        set_contributor_trust(
            subject=self.ordinary,
            level=AccountTrustProfile.TRUST_REVIEW_REQUIRED,
            actor=self.moderator,
            reason='Force whole-entry moderation for provenance propagation test',
        )
        queued = self._publish_species(
            self._client(self.ordinary),
            variety,
            species,
            as_general=False,
            proposed_provenance={
                'growth_duration_pre_cultivation_days': {'sources': [SOURCE], 'scope': 'Farm 2026'},
            },
        )
        self.assertEqual(queued.status_code, status.HTTP_202_ACCEPTED, queued.data)
        entry = PublicCrop.objects.get(crop_species=species, variety='QueuedVar')
        [proposal] = PublicCropChangeProposal.objects.filter(public_crop=entry)

        approved = self._client(self.moderator).post(
            f'{API}/public-crops/{proposal.public_crop_id}/change-proposals/{proposal.pk}/approve/',
            {
                'expected_version': proposal.public_crop.version,
                'expected_proposal_updated_at': proposal.updated_at.isoformat(),
                'expected_proposal_revision': proposal.revision,
            },
            format='json',
        )
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        general_entry = PublicCrop.objects.get(crop_species=species, variety='')
        self.assertIn('growth_duration_pre_cultivation_days', general_entry.field_provenance)
        prov = general_entry.field_provenance['growth_duration_pre_cultivation_days']
        self.assertEqual(prov['status'], 'community')
        self.assertFalse(prov['protected'])
        self.assertEqual(prov['sources'][0]['title'], SOURCE['title'])
        self.assertEqual(prov['scope'], 'Farm 2026')

    def _plant_family(self) -> PlantFamily:
        return PlantFamily.objects.order_by('pk').first() or PlantFamily.objects.create(
            botanical_name='Solanaceae',
            labels={'de': 'Nachtschattengewächse', 'en': 'Nightshade family'},
        )

    def _preview_groups(
        self,
        client: APIClient,
        crop: Crop,
        species: CropSpecies | None = None,
        *,
        as_general: bool = False,
        field_updates: dict[str, Any] | None = None,
    ) -> list[str]:
        params: dict[str, Any] = {'original_language_code': 'de'}
        if species is not None:
            params['crop_species_id'] = species.id
        if as_general:
            params['publish_as_general'] = True
        if field_updates is not None:
            params['field_updates'] = field_updates
            response = client.post(
                f'{API}/crops/{crop.id}/publish-public/preview/', params, format='json',
            )
        else:
            response = client.get(f'{API}/crops/{crop.id}/publish-public/preview/', params)
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        return response.data['contributed_provenance_groups']

    def test_variety_with_existing_general_entry_excludes_inherited_groups_from_preview(
        self,
    ) -> None:
        species = self._fresh_species('existing-general-groups')
        family = self._plant_family()
        PublicCrop.objects.create(
            name=species.name,
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=species,
            original_language_code='de',
            created_by=self.moderator,
            version=1,
            crop_family=family,
            nutrient_demand='high',
            growth_duration_days=75,
            harvest_duration_days=30,
            row_spacing_m=0.6,
        )
        self._local_crop(
            species,
            crop_family=family,
            nutrient_demand='high',
            growth_duration_days=75,
            harvest_duration_days=30,
            row_spacing_m=0.6,
        )
        variety = self._local_crop(
            species,
            variety='San Marzano',
            growth_duration_days=None,
            harvest_duration_days=None,
            seed_type='open_pollinated',
            notes='Aromatic plum tomato',
        )

        groups = self._preview_groups(self._client(self.trusted), variety, species)

        self.assertEqual(groups, ['seed_type', 'notes'])

        published = self._publish_species(
            self._client(self.trusted),
            variety,
            species,
            as_general=False,
            proposed_provenance={
                group: {'sources': [SOURCE], 'scope': ''} for group in groups
            },
        )
        self.assertEqual(published.status_code, status.HTTP_201_CREATED, published.data)
        entry = PublicCrop.objects.get(crop_species=species, variety='San Marzano')
        self.assertEqual(set(entry.field_provenance.keys()), {'seed_type', 'notes'})

    def test_variety_published_with_new_general_entry_offers_and_stores_inherited_groups(
        self,
    ) -> None:
        species = self._fresh_species('co-created-general-groups')
        family = self._plant_family()
        self._local_crop(
            species,
            crop_family=family,
            nutrient_demand='high',
            growth_duration_days=75,
            harvest_duration_days=30,
            row_spacing_m=0.6,
        )
        variety = self._local_crop(
            species,
            variety='Early Girl',
            growth_duration_days=None,
            harvest_duration_days=None,
            seed_type='f1_hybrid',
            notes='Early fruit set',
        )

        groups = self._preview_groups(self._client(self.trusted), variety, species)

        self.assertIn('crop_family', groups)
        self.assertIn('nutrient_demand', groups)
        self.assertIn('growth_duration_pre_cultivation_days', groups)
        self.assertIn('harvest_duration_days', groups)
        self.assertIn('row_spacing_m', groups)
        self.assertIn('seed_type', groups)
        self.assertIn('notes', groups)
        self.assertNotIn('variety', groups)

        published = self._publish_species(
            self._client(self.trusted),
            variety,
            species,
            as_general=False,
            proposed_provenance={
                'crop_family': {'sources': [SOURCE], 'scope': 'Botanical'},
                'row_spacing_m': {'sources': [SOURCE], 'scope': 'Spacing'},
                'seed_type': {'sources': [SOURCE], 'scope': 'Variety'},
            },
        )
        self.assertEqual(published.status_code, status.HTTP_201_CREATED, published.data)
        general_entry = PublicCrop.objects.get(crop_species=species, variety='')
        variety_entry = PublicCrop.objects.get(crop_species=species, variety='Early Girl')
        self.assertIn('crop_family', general_entry.field_provenance)
        self.assertIn('row_spacing_m', general_entry.field_provenance)
        self.assertEqual(
            general_entry.field_provenance['crop_family']['sources'][0]['title'],
            SOURCE['title'],
        )
        self.assertIn('seed_type', variety_entry.field_provenance)
        self.assertNotIn('crop_family', variety_entry.field_provenance)

    def test_variety_offers_and_stores_required_value_missing_on_existing_general_entry(
        self,
    ) -> None:
        species = self._fresh_species('incomplete-general-groups')
        family = self._plant_family()
        general_entry = PublicCrop.objects.create(
            name=species.name,
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=species,
            original_language_code='de',
            created_by=self.moderator,
            version=1,
            crop_family=family,
            growth_duration_days=None,
            harvest_duration_days=30,
            row_spacing_m=0.5,
        )
        self._local_crop(
            species,
            crop_family=family,
            growth_duration_days=80,
            harvest_duration_days=30,
            row_spacing_m=0.5,
        )
        variety = self._local_crop(
            species,
            variety='Gap Filler',
            growth_duration_days=None,
            harvest_duration_days=None,
            notes='Carries missing duration',
        )

        groups = self._preview_groups(self._client(self.trusted), variety, species)

        self.assertEqual(groups, ['notes', 'growth_duration_pre_cultivation_days'])

        published = self._publish_species(
            self._client(self.trusted),
            variety,
            species,
            as_general=False,
            proposed_provenance={
                'growth_duration_pre_cultivation_days': {'sources': [SOURCE], 'scope': 'Trial'},
                'notes': {'sources': [SOURCE], 'scope': ''},
            },
        )
        self.assertEqual(published.status_code, status.HTTP_201_CREATED, published.data)
        general_entry.refresh_from_db()
        variety_entry = PublicCrop.objects.get(crop_species=species, variety='Gap Filler')
        self.assertEqual(variety_entry.growth_duration_days, 80)
        self.assertIn('growth_duration_pre_cultivation_days', variety_entry.field_provenance)
        self.assertIn('notes', variety_entry.field_provenance)
        self.assertNotIn(GROWTH_FIELD, general_entry.field_provenance or {})

    def test_preview_omits_pinned_fields_and_includes_inline_required_updates(self) -> None:
        species = self._fresh_species('pinned-and-inline-groups')
        family = self._plant_family()
        general_entry = PublicCrop.objects.create(
            name=species.name,
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=species,
            original_language_code='de',
            created_by=self.moderator,
            version=1,
            crop_family=family,
            growth_duration_days=None,
            harvest_duration_days=25,
        )
        self._local_crop(
            species,
            crop_family=family,
            growth_duration_days=None,
            harvest_duration_days=25,
        )
        variety = self._local_crop(
            species,
            variety='Pinned Inline',
            growth_duration_days=None,
            harvest_duration_days=None,
            row_spacing_m=0.45,
            notes='Own note',
        )
        # Pin row_spacing_m locally on a linked crop (e.g. withdrawn entry republish).
        withdrawn_entry = PublicCrop.objects.create(
            name=species.name,
            variety='Pinned Inline',
            status=PublicCrop.STATUS_WITHDRAWN,
            crop_species=species,
            original_language_code='de',
            created_by=self.trusted,
            source_project=self.project,
            source_project_crop=variety,
            version=1,
            row_spacing_m=0.45,
            notes='Own note',
        )
        Crop.objects.filter(pk=variety.pk).update(
            source_public_crop=withdrawn_entry,
            source_public_version=1,
            library_pinned_fields=['row_spacing_m'],
        )
        variety.refresh_from_db()
        self.assertIsNotNone(general_entry)

        without_inline = self._preview_groups(self._client(self.trusted), variety, species)
        self.assertEqual(without_inline, ['notes'])

        with_inline = self._preview_groups(
            self._client(self.trusted),
            variety,
            species,
            field_updates={'growth_duration_days': 68},
        )
        self.assertEqual(with_inline, ['notes', 'growth_duration_pre_cultivation_days'])

    def test_queued_variety_under_existing_general_drops_non_contributed_sources(self) -> None:
        species = self._fresh_species('queued-existing-general-filter')
        family = self._plant_family()
        PublicCrop.objects.create(
            name=species.name,
            variety='',
            status=PublicCrop.STATUS_PUBLISHED,
            crop_species=species,
            original_language_code='de',
            created_by=self.moderator,
            version=1,
            crop_family=family,
            growth_duration_days=75,
            harvest_duration_days=30,
            row_spacing_m=0.6,
        )
        self._local_crop(
            species,
            crop_family=family,
            growth_duration_days=75,
            harvest_duration_days=30,
            row_spacing_m=0.6,
        )
        variety = self._local_crop(
            species,
            variety='Queued Filtered',
            growth_duration_days=None,
            harvest_duration_days=None,
            notes='Crisp variety note',
        )
        set_contributor_trust(
            subject=self.ordinary,
            level=AccountTrustProfile.TRUST_REVIEW_REQUIRED,
            actor=self.moderator,
            reason='Force whole-entry moderation for source filtering test',
        )

        queued = self._publish_species(
            self._client(self.ordinary),
            variety,
            species,
            as_general=False,
            proposed_provenance={
                'crop_family': {'sources': [SOURCE], 'scope': ''},
                'row_spacing_m': {'sources': [SOURCE], 'scope': ''},
                'growth_duration_days': {'sources': [SOURCE], 'scope': ''},
                'notes': {'sources': [SOURCE], 'scope': ''},
            },
        )
        self.assertEqual(queued.status_code, status.HTTP_202_ACCEPTED, queued.data)
        entry = PublicCrop.objects.get(crop_species=species, variety='Queued Filtered')
        [proposal] = PublicCropChangeProposal.objects.filter(public_crop=entry)
        self.assertEqual(list(proposal.proposed_provenance.keys()), ['notes'])

        queue = self._client(self.moderator).get(f'{API}/public-crops/moderation-queue/')
        self.assertEqual(queue.status_code, status.HTTP_200_OK, queue.data)
        row = next(
            item for item in queue.data['results'] if item['public_crop']['id'] == entry.pk
        )
        self.assertEqual(list(row['proposed_provenance'].keys()), ['notes'])

    def test_queued_variety_with_new_general_keeps_general_sources_and_drops_empty_ones(
        self,
    ) -> None:
        species = self._fresh_species('queued-new-general-filter')
        family = self._plant_family()
        self._local_crop(
            species,
            crop_family=family,
            growth_duration_days=85,
            harvest_duration_days=25,
        )
        variety = self._local_crop(
            species,
            variety='Queued CoGeneral',
            growth_duration_days=None,
            harvest_duration_days=None,
            notes='Own variety note',
        )
        set_contributor_trust(
            subject=self.ordinary,
            level=AccountTrustProfile.TRUST_REVIEW_REQUIRED,
            actor=self.moderator,
            reason='Force whole-entry moderation for co-created general source test',
        )

        queued = self._publish_species(
            self._client(self.ordinary),
            variety,
            species,
            as_general=False,
            proposed_provenance={
                'crop_family': {'sources': [SOURCE], 'scope': 'Family'},
                'growth_duration_pre_cultivation_days': {'sources': [SOURCE], 'scope': 'Duration'},
                'notes': {'sources': [SOURCE], 'scope': 'Own'},
                'sowing_depth': {'sources': [SOURCE], 'scope': 'Unset'},
            },
        )
        self.assertEqual(queued.status_code, status.HTTP_202_ACCEPTED, queued.data)
        entry = PublicCrop.objects.get(crop_species=species, variety='Queued CoGeneral')
        [proposal] = PublicCropChangeProposal.objects.filter(public_crop=entry)
        self.assertEqual(
            set(proposal.proposed_provenance.keys()),
            {'crop_family', 'growth_duration_pre_cultivation_days', 'notes'},
        )

        approved = self._client(self.moderator).post(
            f'{API}/public-crops/{proposal.public_crop_id}/change-proposals/{proposal.pk}/approve/',
            {
                'expected_version': proposal.public_crop.version,
                'expected_proposal_updated_at': proposal.updated_at.isoformat(),
                'expected_proposal_revision': proposal.revision,
            },
            format='json',
        )
        self.assertEqual(approved.status_code, status.HTTP_200_OK, approved.data)
        general_entry = PublicCrop.objects.get(crop_species=species, variety='')
        entry.refresh_from_db()
        self.assertIn('crop_family', general_entry.field_provenance)
        self.assertIn('growth_duration_pre_cultivation_days', general_entry.field_provenance)
        self.assertIn('notes', entry.field_provenance)
        self.assertNotIn('crop_family', entry.field_provenance or {})
        self.assertNotIn('sowing_depth', general_entry.field_provenance or {})


class NameSuggestionRoutingTests(LiveContributionTestBase):
    """Advisory name hints for new varieties never block but always route to review (#2421)."""

    def _variety_entry(self, variety: str, species: CropSpecies | None = None) -> PublicCrop:
        species = species or self.species
        return PublicCrop.objects.create(
            name=species.name, variety=variety, status=PublicCrop.STATUS_PUBLISHED,
            crop_species=species, original_language_code='de', created_by=self.moderator,
            version=1,
        )

    def _preview(self, client: APIClient, crop: Crop):
        return client.get(
            f'{API}/crops/{crop.id}/publish-public/preview/',
            {'crop_species_id': self.species.id, 'original_language_code': 'de'},
        )

    def test_clean_variety_still_publishes_live_for_a_trusted_account(self) -> None:
        crop = self._local_spinach(variety='Nantaise 2')

        response = self._publish(self._client(self.trusted), crop)

        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)

    def test_preview_suggests_the_composite_name_without_blocking(self) -> None:
        entry = self._variety_entry('Nantaise 2/Milan')
        crop = self._local_spinach(variety='Nantaise 2')

        response = self._preview(self._client(self.trusted), crop)

        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.assertTrue(response.data['can_publish'])
        self.assertEqual(response.data['duplicates'], [])
        self.assertEqual(
            [(item['id'], item['kind']) for item in response.data['name_suggestions']],
            [(entry.id, 'composite_name')],
        )
        self.assertIsNone(response.data['type_name_match'])

    def test_a_suggested_new_variety_is_reviewed_with_the_contributors_explanation(self) -> None:
        self._variety_entry('Nantaise 2/Milan')
        crop = self._local_spinach(variety='Nantaise 2')

        response = self._publish(
            self._client(self.trusted), crop,
            proposal_reason='Different breeder, shorter roots',
        )

        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        self.assertEqual(
            response.data['contribution']['whole_review_reason'], 'possible_duplicate',
        )
        proposal = PublicCropChangeProposal.objects.get(
            proposed_by=self.trusted, status=PublicCropChangeProposal.STATUS_PENDING,
        )
        detail = self._client(self.moderator).get(
            f'{API}/public-crops/moderation-queue/{proposal.pk}/',
        )
        self.assertEqual(detail.status_code, status.HTTP_200_OK, detail.data)
        review = detail.data['review']
        self.assertEqual(review['contributor_note'], 'Different breeder, shorter roots')
        self.assertEqual(
            [item['variety'] for item in review['name_suggestions']], ['Nantaise 2/Milan'],
        )
        self.assertFalse(review['bulk_eligible'])
        self.assertNotIn('_contributor_note', detail.data['proposed_data'])

    def test_exact_known_name_stays_a_blocking_duplicate(self) -> None:
        self._variety_entry('Nantaise 2')
        crop = self._local_spinach(variety='nantaise 2')

        preview = self._preview(self._client(self.trusted), crop)
        response = self._publish(self._client(self.trusted), crop)

        self.assertFalse(preview.data['can_publish'])
        self.assertEqual(len(preview.data['duplicates']), 1)
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT, response.data)
        self.assertEqual(response.data['code'], 'duplicate_public_crop')

    def test_f1_and_f2_and_other_species_are_not_hinted(self) -> None:
        other = CropSpecies.objects.create(
            name='Lauchtest', name_normalized='lauchtest', status=CropSpecies.STATUS_PUBLISHED,
        )
        self._variety_entry('Sungold F1')
        self._variety_entry('Nantaise 2/Milan', species=other)
        for variety in ('Sungold F2', 'Nantaise 2'):
            with self.subTest(variety=variety):
                crop = self._local_spinach(variety=variety)
                response = self._preview(self._client(self.trusted), crop)
                self.assertEqual(response.data['name_suggestions'], [])
                self.assertTrue(response.data['can_publish'])

    def test_a_variety_named_like_its_crop_type_is_flagged_and_reviewed(self) -> None:
        crop = self._local_spinach(variety='Spinat')

        preview = self._preview(self._client(self.trusted), crop)
        response = self._publish(
            self._client(self.trusted), crop, proposal_reason='Marketed cultivar name',
        )

        self.assertEqual(preview.data['type_name_match']['source'], 'name')
        self.assertTrue(preview.data['can_publish'])
        self.assertEqual(response.status_code, status.HTTP_202_ACCEPTED, response.data)
        self.assertEqual(
            response.data['contribution']['whole_review_reason'], 'identity_ambiguous',
        )

    def test_review_carries_the_species_names_of_a_type_name_match(self) -> None:
        CropSpeciesTranslation.objects.update_or_create(
            species=self.species, language_code='en',
            defaults={'common_name': 'Spinach', 'synonyms': ['Spinaci']},
        )
        crop = self._local_spinach(variety='Spinaci')
        self._publish(self._client(self.trusted), crop, proposal_reason='Marketed cultivar name')
        proposal = PublicCropChangeProposal.objects.get(
            proposed_by=self.trusted, status=PublicCropChangeProposal.STATUS_PENDING,
        )

        detail = self._client(self.moderator).get(
            f'{API}/public-crops/moderation-queue/{proposal.pk}/',
        )

        review = detail.data['review']
        self.assertEqual(review['type_name_match']['source'], 'synonym')
        self.assertEqual(review['type_name_species']['name'], 'Spinat')
        self.assertEqual(review['type_name_species']['translations']['en'], 'Spinach')

    def test_name_hints_alone_block_a_bulk_approval(self) -> None:
        from farm.services.public_crop_proposals import REVIEW_APPROVABLE, ProposalReview

        review = ProposalReview(
            proposal_id=1, proposal_updated_at='', kind='new_publish', status=REVIEW_APPROVABLE,
            base_status='not_applicable', base_version=None, current_version=1,
            name_suggestions=({'id': 2},),
        )
        self.assertEqual(review.bulk_blocker, 'possible_duplicate')
