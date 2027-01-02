"""Regression tests for bulk-updating project crops from the public crop library (#2466)."""

from __future__ import annotations

from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from rest_framework.test import APIClient, APITestCase

from crops.models import CropSpecies
from farm.history.import_operations import undo_crop_import
from farm.models import (
    BatchOperation,
    Crop,
    CropCompanion,
    EntityRevision,
    Project,
    ProjectApiToken,
    ProjectMembership,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropRevision,
)
from farm.services import public_crop_bulk_update
from farm.services.public_crop_bulk_update import (
    BULK_LIBRARY_UPDATE_SOURCE,
    MAX_BULK_LIBRARY_UPDATE_CROPS,
)
from farm.services.public_crops import (
    create_public_crop_revision,
    ensure_public_crop_revision,
    update_public_crop_directly,
)

GROWTH_FIELD = 'growth_duration_pre_cultivation_days'

User = get_user_model()

API = '/openfarmplanner/api'
PREVIEW_URL = f'{API}/crops/bulk-library-update/preview/'
APPLY_URL = f'{API}/crops/bulk-library-update/'


class BulkLibraryUpdateTests(APITestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='grower', email='grower@example.com', password='password123',
        )
        self.maintainer = User.objects.create_user(
            username='maintainer',
            email='maintainer@example.com',
            password='password123',
            is_staff=True,
        )
        self.project = Project.objects.create(
            name='Market Garden', slug='market-garden-2466',
        )
        ProjectMembership.objects.create(
            project=self.project, user=self.user, role=ProjectMembership.ROLE_ADMIN,
        )
        self.client.force_authenticate(user=self.user)
        self.headers = {'HTTP_X_PROJECT_ID': str(self.project.pk)}

    def _make_species(
        self, name: str, *, status: str = CropSpecies.STATUS_PUBLISHED,
    ) -> CropSpecies:
        return CropSpecies.objects.create(name=f'{name} Bulk2466', status=status)

    def _make_linked_pair(
        self,
        *,
        species: CropSpecies | None = None,
        name: str = 'Tomato',
        variety: str = '',
        public_fields: dict | None = None,
        local_overrides: dict | None = None,
        pinned_fields: list[str] | None = None,
        create_baseline: bool = True,
    ) -> tuple[PublicCrop, Crop]:
        species = species or self._make_species(name)
        pub_defaults = {
            'crop_species': species,
            'name': species.name,
            'variety': variety,
            'status': PublicCrop.STATUS_PUBLISHED,
            'version': 1,
            'growth_duration_pre_cultivation_days': 60,
            'harvest_duration_days': 30,
            'expected_yield': 4.0,
            'created_by': self.maintainer,
            'original_language_code': 'en',
        }
        pub_defaults.update(public_fields or {})
        public_crop = PublicCrop.objects.create(**pub_defaults)
        if create_baseline:
            ensure_public_crop_revision(public_crop)

        crop_defaults = {
            'project': self.project,
            'crop_species': species,
            'name': species.name,
            'variety': variety,
            'source_public_crop': public_crop,
            'derived_from_public_crop': public_crop,
            'source_public_version': 1,
            GROWTH_FIELD: pub_defaults[GROWTH_FIELD],
            'harvest_duration_days': pub_defaults['harvest_duration_days'],
            'expected_yield': pub_defaults['expected_yield'],
            'library_pinned_fields': list(pinned_fields or []),
        }
        for key, value in (public_fields or {}).items():
            if hasattr(Crop, key) and key not in {
                'status', 'version', 'created_by', 'original_language_code',
            }:
                crop_defaults[key] = value
        crop = Crop.objects.create(**crop_defaults)
        if local_overrides:
            for key, value in local_overrides.items():
                setattr(crop, key, value)
            crop.save()
        return public_crop, crop

    def _bump_public_crop(self, public_crop: PublicCrop, **data) -> PublicCrop:
        updated = update_public_crop_directly(
            public_crop=public_crop,
            user=self.maintainer,
            data=data,
            allow_variety_rename=True,
        )
        public_crop.refresh_from_db()
        return updated

    def _preview(self, crop_ids: list[int], *, project_id: int | None = None):
        return self.client.post(
            PREVIEW_URL,
            {'expected_project_id': project_id or self.project.pk, 'crop_ids': crop_ids},
            format='json',
            **self.headers,
        )

    def _apply(
        self,
        crop_ids: list[int],
        preview_token: str,
        *,
        conflict_strategy: str = 'keep_local',
        decisions: list[dict] | None = None,
        request_id: str | None = None,
        project_id: int | None = None,
    ):
        payload: dict = {
            'expected_project_id': project_id or self.project.pk,
            'crop_ids': crop_ids,
            'preview_token': preview_token,
            'request_id': request_id or str(uuid4()),
            'conflict_strategy': conflict_strategy,
        }
        if decisions is not None:
            payload['decisions'] = decisions
        return self.client.post(APPLY_URL, payload, format='json', **self.headers)

    def test_mixed_selection_preview_classification_and_read_only(self) -> None:
        pub_eligible, crop_eligible = self._make_linked_pair(name='Carrot')
        self._bump_public_crop(pub_eligible, growth_duration_days=75)

        _pub_current, crop_current = self._make_linked_pair(name='Radish')

        pub_rejected, crop_rejected = self._make_linked_pair(name='Lettuce')
        self._bump_public_crop(pub_rejected, growth_duration_days=50)
        Crop.objects.filter(pk=crop_rejected.pk).update(rejected_public_version=pub_rejected.version)

        pub_withdrawn, crop_withdrawn = self._make_linked_pair(name='Spinach')
        pub_withdrawn.status = PublicCrop.STATUS_WITHDRAWN
        pub_withdrawn.save(update_fields=['status'])

        pending_species = self._make_species('PendingHerb', status=CropSpecies.STATUS_PROPOSED)
        pub_pending, crop_pending = self._make_linked_pair(
            species=pending_species, name='PendingHerb',
        )
        self._bump_public_crop(pub_pending, growth_duration_days=80)

        crop_unlinked = Crop.objects.create(project=self.project, name='Own Kale')

        other_project = Project.objects.create(name='Foreign', slug='foreign-2466')
        foreign_crop = Crop.objects.create(project=other_project, name='Secret Crop')

        rev_before = EntityRevision.objects.count()
        batch_before = BatchOperation.objects.count()

        response = self._preview([
            crop_eligible.pk,
            crop_eligible.pk,  # duplicate ID deduplicated
            crop_current.pk,
            crop_rejected.pk,
            crop_withdrawn.pk,
            crop_pending.pk,
            crop_unlinked.pk,
            foreign_crop.pk,
            999999,
        ])
        self.assertEqual(response.status_code, 200, response.json())
        data = response.json()
        summary = data['summary']
        self.assertEqual(summary['selected_count'], 8)
        self.assertEqual(summary['eligible_count'], 1)
        self.assertEqual(summary['up_to_date_count'], 1)
        self.assertEqual(summary['rejected_count'], 1)
        self.assertEqual(summary['unlinked_count'], 1)
        self.assertEqual(summary['unavailable_count'], 2)
        self.assertEqual(summary['error_count'], 2)
        self.assertEqual(summary['safe_update_count'], 1)
        self.assertEqual(summary['conflict_count'], 0)

        by_id = {item['crop_id']: item for item in data['items']}
        self.assertEqual(by_id[crop_eligible.pk]['status'], 'eligible')
        self.assertEqual(by_id[crop_current.pk]['status'], 'up_to_date')
        self.assertEqual(by_id[crop_rejected.pk]['status'], 'rejected')
        self.assertEqual(by_id[crop_withdrawn.pk]['unavailable_reason'], 'entry_withdrawn')
        self.assertEqual(by_id[crop_pending.pk]['unavailable_reason'], 'crop_species_pending')
        self.assertEqual(by_id[crop_unlinked.pk]['status'], 'unlinked')
        # Foreign crop and nonexistent ID look identical (no cross-project leak).
        self.assertEqual(by_id[foreign_crop.pk]['status'], 'error')
        self.assertEqual(by_id[foreign_crop.pk]['crop_name'], '')
        self.assertEqual(by_id[999999]['status'], 'error')

        # Preview is strictly read-only.
        self.assertEqual(EntityRevision.objects.count(), rev_before)
        self.assertEqual(BatchOperation.objects.count(), batch_before)

    def test_single_confirmation_applies_safe_updates_fills_and_logical_groups(self) -> None:
        companion_species = self._make_species('Basil')
        Crop.objects.create(project=self.project, crop_species=companion_species, name='Basil')

        pub1, crop1 = self._make_linked_pair(
            name='Tomato',
            public_fields={
                'growth_duration_pre_cultivation_days': 60,
                'sowing_depth_m': None,
                'sowing_depth_max_m': None,
                'seed_rate_value': None,
                'seed_rate_unit': None,
            },
        )
        self._bump_public_crop(
            pub1,
            growth_duration_days=70,
            sowing_depth_m=0.01,
            sowing_depth_max_m=0.02,
            seed_rate_value=5.0,
            seed_rate_unit='g_per_m2',
            companions=[{
                'species': companion_species.pk,
                'species_name': 'Basil',
                'family': None,
                'kind': 'good',
                'reason': '',
                'note': '',
            }],
        )

        pub2, crop2 = self._make_linked_pair(
            name='Pepper',
            public_fields={'germination_days_min': None, 'germination_days_max': None},
        )
        self._bump_public_crop(pub2, germination_days_min=10, germination_days_max=18)

        preview_res = self._preview([crop1.pk, crop2.pk])
        self.assertEqual(preview_res.status_code, 200, preview_res.json())
        preview = preview_res.json()
        # crop1: growth_duration_days (safe_update), sowing_depth/seed_rate/companions (safe_fill)
        # crop2: germination_days (safe_fill)
        self.assertEqual(preview['summary']['safe_update_count'], 1)
        self.assertEqual(preview['summary']['safe_fill_count'], 4)
        self.assertEqual(preview['summary']['conflict_count'], 0)

        apply_res = self._apply([crop1.pk, crop2.pk], preview['preview_token'])
        self.assertEqual(apply_res.status_code, 200, apply_res.json())
        result = apply_res.json()
        self.assertEqual(result['updated_count'], 2)
        self.assertEqual(result['skipped_count'], 0)
        self.assertEqual(result['conflict_count'], 0)
        self.assertEqual(result['failed_count'], 0)
        self.assertIsNotNone(result['batch_id'])

        crop1.refresh_from_db()
        crop2.refresh_from_db()
        self.assertEqual(crop1.growth_duration_days, 70)
        self.assertEqual(crop1.sowing_depth_m, 0.01)
        self.assertEqual(crop1.sowing_depth_max_m, 0.02)
        self.assertEqual(crop1.seed_rate_value, 5.0)
        self.assertEqual(crop1.seed_rate_unit, 'g_per_m2')
        self.assertEqual(crop1.source_public_version, pub1.version)
        self.assertFalse(crop1.is_modified_from_source)
        self.assertTrue(
            CropCompanion.objects.filter(project=self.project, crop=crop1).exists()
            or CropCompanion.objects.filter(project=self.project, companion_crop=crop1).exists()
        )
        self.assertEqual(crop2.germination_days_min, 10)
        self.assertEqual(crop2.germination_days_max, 18)
        self.assertEqual(crop2.source_public_version, pub2.version)

        # Single grouped batch operation with actor attribution + working undo.
        batch = BatchOperation.objects.get(pk=result['batch_id'])
        self.assertEqual(batch.context.get('source'), BULK_LIBRARY_UPDATE_SOURCE)
        self.assertEqual(batch.initiated_by_id, self.user.pk)

        undo_preview = undo_crop_import(self.project, batch, user_name='grower')
        self.assertEqual(undo_preview['conflicts'], [])
        crop1.refresh_from_db()
        crop2.refresh_from_db()
        self.assertEqual(crop1.growth_duration_days, 60)
        self.assertIsNone(crop1.sowing_depth_m)
        self.assertEqual(crop1.source_public_version, 1)
        self.assertIsNone(crop2.germination_days_min)

    def test_keep_local_default_preserves_conflicts_without_auto_pin_or_false_sync(self) -> None:
        pub, crop = self._make_linked_pair(
            name='Cucumber',
            public_fields={
                'growth_duration_pre_cultivation_days': 55,
                'expected_yield': 5.0,
                'harvest_duration_days': 40,
            },
            local_overrides={'expected_yield': 7.5},
            pinned_fields=['harvest_duration_days'],
        )
        self._bump_public_crop(
            pub,
            growth_duration_days=60,
            expected_yield=6.0,
            harvest_duration_days=45,
        )
        pub_version_before = pub.version
        proposals_before = PublicCropChangeProposal.objects.count()

        preview = self._preview([crop.pk]).json()
        self.assertEqual(preview['summary']['safe_update_count'], 1)
        self.assertEqual(preview['summary']['protected_pin_count'], 1)
        self.assertEqual(preview['summary']['conflict_count'], 1)

        apply_res = self._apply([crop.pk], preview['preview_token'], conflict_strategy='keep_local')
        self.assertEqual(apply_res.status_code, 200, apply_res.json())
        result = apply_res.json()
        self.assertEqual(result['updated_count'], 1)
        self.assertEqual(result['kept_local_conflicts'], 1)
        self.assertEqual(result['protected_pins'], 1)

        crop.refresh_from_db()
        # Safe update applied; conflict kept local WITHOUT pinning; pin respected.
        self.assertEqual(crop.growth_duration_days, 60)
        self.assertEqual(crop.expected_yield, 7.5)
        self.assertEqual(crop.harvest_duration_days, 40)
        self.assertEqual(crop.library_pinned_fields, ['harvest_duration_days'])
        # Unresolved incoming library change must NOT mark crop synchronized to v2.
        self.assertEqual(crop.source_public_version, 1)
        self.assertTrue(crop.is_modified_from_source)

        # Public library and proposals untouched.
        pub.refresh_from_db()
        self.assertEqual(pub.version, pub_version_before)
        self.assertEqual(pub.expected_yield, 6.0)
        self.assertEqual(PublicCropChangeProposal.objects.count(), proposals_before)

    def test_take_library_overwrites_unpinned_conflicts_but_protects_pins(self) -> None:
        pub, crop = self._make_linked_pair(
            name='Zucchini',
            public_fields={
                'growth_duration_pre_cultivation_days': 50,
                'expected_yield': 4.0,
                'sowing_depth_m': 0.02,
                'sowing_depth_max_m': 0.03,
            },
            local_overrides={'expected_yield': 6.0},
            pinned_fields=['sowing_depth_m'],
        )
        self._bump_public_crop(
            pub,
            growth_duration_days=55,
            expected_yield=5.0,
            sowing_depth_m=0.03,
            sowing_depth_max_m=0.04,
        )

        preview = self._preview([crop.pk]).json()
        # Partial pin on sowing_depth_m protects the whole sowing_depth group.
        self.assertEqual(preview['summary']['protected_pin_count'], 1)
        self.assertEqual(preview['summary']['conflict_count'], 1)

        apply_res = self._apply(
            [crop.pk], preview['preview_token'], conflict_strategy='take_library',
        )
        self.assertEqual(apply_res.status_code, 200, apply_res.json())
        crop.refresh_from_db()
        self.assertEqual(crop.growth_duration_days, 55)
        self.assertEqual(crop.expected_yield, 5.0)
        # Pinned group untouched and still pinned (partial pin protects whole range group)!
        self.assertEqual(crop.sowing_depth_m, 0.02)
        self.assertEqual(crop.sowing_depth_max_m, 0.03)
        self.assertEqual(crop.library_pinned_fields, ['sowing_depth_m'])
        self.assertEqual(crop.source_public_version, pub.version)
        # Unpinned sibling endpoint still differs, so is_modified_from_source stays True.
        self.assertTrue(crop.is_modified_from_source)

    def test_individual_decisions_support_mixed_take_keep_and_pin(self) -> None:
        pub, crop = self._make_linked_pair(
            name='Bean',
            public_fields={
                'growth_duration_pre_cultivation_days': 55,
                'harvest_duration_days': 25,
                'expected_yield': 2.0,
            },
            local_overrides={
                'growth_duration_pre_cultivation_days': 62,
                'harvest_duration_days': 35,
                'expected_yield': 3.2,
            },
        )
        self._bump_public_crop(
            pub,
            growth_duration_days=58,
            harvest_duration_days=30,
            expected_yield=2.5,
        )

        preview = self._preview([crop.pk]).json()
        self.assertEqual(preview['summary']['conflict_count'], 3)

        apply_res = self._apply(
            [crop.pk],
            preview['preview_token'],
            conflict_strategy='individual',
            decisions=[{
                'crop_id': crop.pk,
                'groups': {
                    'growth_duration_pre_cultivation_days': 'take_library',
                    'harvest_duration_days': 'keep_local_and_pin',
                    'expected_yield': 'keep_local',
                },
            }],
        )
        self.assertEqual(apply_res.status_code, 200, apply_res.json())
        result = apply_res.json()
        self.assertEqual(result['applied_conflict_library'], 1)
        self.assertEqual(result['pinned_conflicts'], 1)
        self.assertEqual(result['kept_local_conflicts'], 1)

        crop.refresh_from_db()
        self.assertEqual(crop.growth_duration_days, 58)
        self.assertEqual(crop.harvest_duration_days, 35)
        self.assertEqual(crop.expected_yield, Decimal('3.20'))
        self.assertEqual(crop.library_pinned_fields, ['harvest_duration_days'])
        # Because expected_yield was kept local unpinned, version stays at 1.
        self.assertEqual(crop.source_public_version, 1)

    def test_missing_baseline_intentional_clearing_and_library_removal_are_conflicts(self) -> None:
        # 1. Missing baseline -> never inferred safe even if is_modified_from_source is False.
        pub_no_base, crop_no_base = self._make_linked_pair(
            name='Beetroot',
            public_fields={'growth_duration_pre_cultivation_days': 65},
            create_baseline=False,
        )
        PublicCropRevision.objects.filter(public_crop=pub_no_base).delete()
        PublicCrop.objects.filter(pk=pub_no_base.pk).update(
            version=2, growth_duration_pre_cultivation_days=80,
        )
        Crop.objects.filter(pk=crop_no_base.pk).update(is_modified_from_source=False)

        # 2. Intentional local clearing & 3. Library value disappeared.
        pub_edge, crop_edge = self._make_linked_pair(
            name='Radicchio',
            public_fields={'growth_duration_pre_cultivation_days': 70, 'expected_yield': 3.5},
            local_overrides={'growth_duration_pre_cultivation_days': None},
        )
        self._bump_public_crop(pub_edge, growth_duration_days=75, expected_yield=None)

        preview = self._preview([crop_no_base.pk, crop_edge.pk]).json()
        by_id = {item['crop_id']: item for item in preview['items']}

        no_base_groups = {g['group']: g for g in by_id[crop_no_base.pk]['groups']}
        self.assertEqual(no_base_groups[GROWTH_FIELD]['classification'], 'conflict')
        self.assertEqual(
            no_base_groups[GROWTH_FIELD]['conflict_reason'], 'missing_baseline',
        )

        edge_groups = {g['group']: g for g in by_id[crop_edge.pk]['groups']}
        self.assertEqual(edge_groups[GROWTH_FIELD]['classification'], 'conflict')
        self.assertEqual(edge_groups[GROWTH_FIELD]['conflict_reason'], 'locally_cleared')
        self.assertFalse(edge_groups['growth_duration_pre_cultivation_days']['pinnable'])
        self.assertEqual(edge_groups['expected_yield']['classification'], 'conflict')
        self.assertEqual(edge_groups['expected_yield']['conflict_reason'], 'library_removed')

        # Applying with default keep_local leaves all three untouched!
        apply_res = self._apply([crop_no_base.pk, crop_edge.pk], preview['preview_token'])
        self.assertEqual(apply_res.status_code, 200, apply_res.json())
        self.assertEqual(apply_res.json()['updated_count'], 0)
        self.assertEqual(apply_res.json()['skipped_count'], 2)

        crop_no_base.refresh_from_db()
        crop_edge.refresh_from_db()
        self.assertEqual(crop_no_base.growth_duration_days, 65)
        self.assertIsNone(crop_edge.growth_duration_days)
        self.assertEqual(crop_edge.expected_yield, 3.5)

        # Pinning an intentionally cleared empty field must be rejected with 400.
        bad_pin = self._apply(
            [crop_edge.pk],
            self._preview([crop_edge.pk]).json()['preview_token'],
            conflict_strategy='individual',
            decisions=[{
                'crop_id': crop_edge.pk,
                'groups': {'growth_duration_pre_cultivation_days': 'keep_local_and_pin'},
            }],
        )
        self.assertEqual(bad_pin.status_code, 400)
        self.assertEqual(bad_pin.json()['code'], 'library_pin_field_empty')

    def test_parent_and_variety_in_same_batch_preserve_inheritance(self) -> None:
        species = self._make_species('Pea')
        pub_general, general = self._make_linked_pair(
            species=species,
            name='Pea',
            public_fields={'growth_duration_pre_cultivation_days': 60, 'harvest_duration_days': 25},
        )
        pub_variety, variety = self._make_linked_pair(
            species=species,
            name='Pea',
            variety='Kelvedon Wonder',
            public_fields={'growth_duration_pre_cultivation_days': 60, 'harvest_duration_days': 25},
        )
        # Variety inherits growth_duration_days from general crop (stored raw value is None).
        Crop.objects.filter(pk=variety.pk).update(
            growth_duration_pre_cultivation_days=None, is_modified_from_source=False,
        )
        variety.refresh_from_db()

        self._bump_public_crop(pub_general, growth_duration_days=68)
        self._bump_public_crop(pub_variety, growth_duration_days=68)

        # Preview with variety listed BEFORE parent — service must still process parent first!
        preview = self._preview([variety.pk, general.pk]).json()
        self.assertEqual(preview['summary']['eligible_count'], 2)
        # Only counted once on parent (no double-counting on variety)!
        self.assertEqual(preview['summary']['safe_update_count'], 1)
        by_id = {item['crop_id']: item for item in preview['items']}
        self.assertTrue(by_id[variety.pk]['inherits_from_parent_update'])

        apply_res = self._apply([variety.pk, general.pk], preview['preview_token'])
        self.assertEqual(apply_res.status_code, 200, apply_res.json())
        self.assertEqual(apply_res.json()['updated_count'], 2)

        general.refresh_from_db()
        variety.refresh_from_db()
        self.assertEqual(general.growth_duration_days, 68)
        # Live inheritance preserved: variety raw field stays None (not frozen as override)!
        self.assertIsNone(variety.growth_duration_days)
        self.assertEqual(variety.source_public_version, pub_variety.version)
        self.assertFalse(variety.is_modified_from_source)

    def test_stale_preview_project_change_idempotency_and_permissions(self) -> None:
        pub, crop = self._make_linked_pair(name='Leek')
        self._bump_public_crop(pub, growth_duration_days=110)

        preview = self._preview([crop.pk]).json()
        token = preview['preview_token']

        # Wrong expected_project_id -> 409.
        wrong_project = self._apply([crop.pk], token, project_id=self.project.pk + 99)
        self.assertEqual(wrong_project.status_code, 409)
        self.assertEqual(wrong_project.json()['code'], 'bulk_library_update_project_changed')

        # Concurrent local edit invalidates preview token -> 409 with zero writes.
        crop.notes = 'Concurrent edit'
        crop.save()
        stale_res = self._apply([crop.pk], token)
        self.assertEqual(stale_res.status_code, 409)
        self.assertEqual(stale_res.json()['code'], 'bulk_library_update_stale_preview')
        crop.refresh_from_db()
        self.assertEqual(crop.growth_duration_days, 60)

        # Fresh preview succeeds and duplicate request_id replays cleanly.
        fresh_preview = self._preview([crop.pk]).json()
        req_id = str(uuid4())
        first = self._apply([crop.pk], fresh_preview['preview_token'], request_id=req_id)
        self.assertEqual(first.status_code, 200, first.json())
        second = self._apply([crop.pk], fresh_preview['preview_token'], request_id=req_id)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.json()['batch_id'], second.json()['batch_id'])

        # API token is denied (session-only endpoint).
        _, raw_token = ProjectApiToken.create_token(
            user=self.user, project=self.project, name='CI Token',
        )
        token_client = APIClient()
        token_client.credentials(HTTP_AUTHORIZATION=f'Bearer {raw_token}')
        token_res = token_client.post(
            PREVIEW_URL,
            {'expected_project_id': self.project.pk, 'crop_ids': [crop.pk]},
            format='json',
        )
        self.assertEqual(token_res.status_code, 403)

        # Non-member is denied.
        outsider = User.objects.create_user(
            username='outsider', email='outsider@example.com', password='password123',
        )
        outsider_client = APIClient()
        outsider_client.force_authenticate(user=outsider)
        outsider_res = outsider_client.post(
            PREVIEW_URL,
            {'expected_project_id': self.project.pk, 'crop_ids': [crop.pk]},
            format='json',
            HTTP_X_PROJECT_ID=str(self.project.pk),
        )
        self.assertIn(outsider_res.status_code, (400, 403))

        # Bounded selection limit enforced.
        over_limit = self._preview(list(range(1, MAX_BULK_LIBRARY_UPDATE_CROPS + 2)))
        self.assertEqual(over_limit.status_code, 400)

    def test_identity_conflict_isolated_per_crop_via_savepoint(self) -> None:
        species_a = self._make_species('ChardOld')
        pub_a, crop_a = self._make_linked_pair(species=species_a, name='ChardOld')
        # Another general crop already owns the renamed target name in this project.
        Crop.objects.create(project=self.project, name='ChardTaken')

        # Simulate canonical name change on public entry (e.g. species rename).
        PublicCrop.objects.filter(pk=pub_a.pk).update(
            name='ChardTaken', name_normalized='chardtaken', version=2,
        )
        pub_a.refresh_from_db()
        create_public_crop_revision(
            public_crop=pub_a, user=self.maintainer, action=PublicCropRevision.ACTION_UPDATED,
        )

        pub_b, crop_b = self._make_linked_pair(name='Fennel')
        self._bump_public_crop(pub_b, growth_duration_days=90)

        preview = self._preview([crop_a.pk, crop_b.pk]).json()
        apply_res = self._apply([crop_a.pk, crop_b.pk], preview['preview_token'])
        self.assertEqual(apply_res.status_code, 200, apply_res.json())
        result = apply_res.json()
        self.assertEqual(result['updated_count'], 1)
        self.assertEqual(result['conflict_count'], 1)
        by_id = {o['crop_id']: o for o in result['outcomes']}
        self.assertEqual(by_id[crop_a.pk]['status'], 'conflict')
        self.assertEqual(by_id[crop_a.pk]['reason'], 'crop_name_conflict')
        self.assertEqual(by_id[crop_b.pk]['status'], 'updated')

        crop_a.refresh_from_db()
        crop_b.refresh_from_db()
        self.assertEqual(crop_a.name, species_a.name)
        self.assertEqual(crop_b.growth_duration_days, 90)

    def test_unexpected_failure_on_a_later_crop_undoes_the_earlier_ones(self) -> None:
        pub_a, crop_a = self._make_linked_pair(name='Leek')
        pub_b, crop_b = self._make_linked_pair(name='Radish')
        self._bump_public_crop(pub_a, growth_duration_days=90)
        self._bump_public_crop(pub_b, growth_duration_days=90)
        preview = self._preview([crop_a.pk, crop_b.pk]).json()

        def stored():
            return (
                list(Crop.objects.filter(project=self.project).order_by('pk').values()),
                EntityRevision.objects.filter(project=self.project).count(),
                BatchOperation.objects.filter(project=self.project).count(),
            )

        before = stored()
        written = []
        write_crop = public_crop_bulk_update._write_single_crop_update

        def write_first_then_fail(**kwargs):
            if written:
                raise RuntimeError('synthetic failure on the second crop')
            write_crop(**kwargs)
            written.append(Crop.objects.get(pk=kwargs['crop'].pk).growth_duration_days)

        self.client.raise_request_exception = False
        with patch.object(
            public_crop_bulk_update, '_write_single_crop_update',
            side_effect=write_first_then_fail,
        ):
            response = self._apply([crop_a.pk, crop_b.pk], preview['preview_token'])

        self.assertEqual(written, [90])
        self.assertEqual(response.status_code, 500)
        self.assertEqual(stored(), before)

    def test_mirrored_legacy_seed_rate_does_not_cause_false_conflict(self) -> None:
        pub, crop = self._make_linked_pair(
            name='Zucchini',
            public_fields={
                'growth_duration_pre_cultivation_days': 50,
                'cultivation_type': 'pre_cultivation',
                'cultivation_types': ['pre_cultivation'],
                'seed_rate_by_cultivation': {
                    'pre_cultivation': {'value': 1, 'unit': 'seeds_per_plant'},
                },
                'seed_rate_value': None,
                'seed_rate_unit': None,
            },
        )
        # Simulate a linked crop that already wrote legacy mirror fields on save.
        Crop.objects.filter(pk=crop.pk).update(
            seed_rate_value=1.0,
            seed_rate_unit='seeds_per_plant',
            is_modified_from_source=True,
        )
        self._bump_public_crop(pub, growth_duration_days=55)

        preview_res = self._preview([crop.pk])
        self.assertEqual(preview_res.status_code, 200, preview_res.json())
        preview = preview_res.json()
        self.assertEqual(preview['summary']['safe_update_count'], 1)
        self.assertEqual(preview['summary']['conflict_count'], 0)
        groups = [group['group'] for group in preview['items'][0]['groups']]
        self.assertEqual(groups, ['growth_duration_pre_cultivation_days'])


    def _make_inheriting_variety(
        self, *, name: str, general_yield: Decimal, baseline_yield: Decimal | None,
    ) -> tuple[PublicCrop, Crop]:
        """A linked Sorte without an own expected yield below a Kultur that has one."""
        species = self._make_species(name)
        Crop.objects.create(
            project=self.project,
            crop_species=species,
            name=species.name,
            growth_duration_days=60,
            harvest_duration_days=30,
            expected_yield=general_yield,
        )
        pub, variety = self._make_linked_pair(
            species=species,
            name=name,
            variety='Gold',
            public_fields={'expected_yield': baseline_yield},
        )
        Crop.objects.filter(pk=variety.pk).update(
            expected_yield=None, is_modified_from_source=True,
        )
        variety.refresh_from_db()
        return pub, variety

    def test_inherited_value_with_empty_baseline_is_a_safe_fill(self) -> None:
        # #2604 (2a): the Sorte stores no own yield and shows 4.5 from its Kultur.
        pub, variety = self._make_inheriting_variety(
            name='Sammel Gold', general_yield=Decimal('4.5'), baseline_yield=None,
        )
        self._bump_public_crop(pub, expected_yield=3.5)

        preview = self._preview([variety.pk]).json()
        item = preview['items'][0]
        self.assertEqual(item['status'], 'eligible')
        groups = {group['group']: group for group in item['groups']}
        self.assertEqual(groups['expected_yield']['classification'], 'safe_fill')
        self.assertIsNone(groups['expected_yield']['conflict_reason'])
        self.assertTrue(groups['expected_yield']['local_inherited'])
        change = groups['expected_yield']['changes'][0]
        self.assertEqual(Decimal(str(change['local_value'])), Decimal('4.5'))
        self.assertEqual(Decimal(str(change['public_value'])), Decimal('3.5'))
        self.assertEqual(preview['summary']['conflict_count'], 0)

        # The single-crop dialog does not flag it as a local change either.
        single = self.client.get(
            f'{API}/crops/{variety.pk}/public-update/', **self.headers,
        ).json()
        changes = {change['field']: change for change in single['changes']}
        self.assertFalse(changes['expected_yield']['locally_changed'])
        self.assertFalse(changes['expected_yield']['can_keep_local'])

        apply_res = self._apply([variety.pk], preview['preview_token'])
        self.assertEqual(apply_res.status_code, 200, apply_res.json())
        self.assertEqual(apply_res.json()['applied_safe_fills'], 1)
        variety.refresh_from_db()
        self.assertEqual(variety.expected_yield, Decimal('3.5'))
        self.assertEqual(variety.source_public_version, pub.version)

    def test_inherited_value_after_clearing_a_baseline_value_stays_a_conflict(self) -> None:
        # The baseline had an own value the Sorte cleared, so it changed locally.
        pub, variety = self._make_inheriting_variety(
            name='Sammel Klar', general_yield=Decimal('4.5'), baseline_yield=Decimal('3.0'),
        )
        self._bump_public_crop(pub, expected_yield=3.5)

        item = self._preview([variety.pk]).json()['items'][0]
        groups = {group['group']: group for group in item['groups']}
        self.assertEqual(groups['expected_yield']['classification'], 'conflict')

    def test_value_the_library_never_had_is_local_only(self) -> None:
        # #2604 (2b): a local cultivation type the entry never carried.
        empty_cultivation = {'cultivation_types': [], 'cultivation_type': ''}
        pub, crop = self._make_linked_pair(name='Sammel Konflikt', public_fields=empty_cultivation)
        Crop.objects.filter(pk=crop.pk).update(
            cultivation_types=['pre_cultivation'],
            cultivation_type='pre_cultivation',
            is_modified_from_source=True,
        )
        self._bump_public_crop(pub, growth_duration_days=75)
        pub.refresh_from_db()
        self.assertEqual(pub.cultivation_type or '', '')

        preview = self._preview([crop.pk]).json()
        item = preview['items'][0]
        self.assertEqual(item['status'], 'eligible')
        self.assertEqual([group['group'] for group in item['groups']], [GROWTH_FIELD])
        self.assertEqual(preview['summary']['conflict_count'], 0)

        apply_res = self._apply(
            [crop.pk], preview['preview_token'], conflict_strategy='take_library',
        )
        self.assertEqual(apply_res.status_code, 200, apply_res.json())
        crop.refresh_from_db()
        self.assertEqual(crop.growth_duration_days, 75)
        self.assertEqual(crop.cultivation_types, ['pre_cultivation'])
        self.assertEqual(crop.cultivation_type, 'pre_cultivation')
        self.assertEqual(crop.source_public_version, pub.version)

    def test_local_only_difference_alone_leaves_the_crop_up_to_date(self) -> None:
        empty_cultivation = {'cultivation_types': [], 'cultivation_type': ''}
        pub, crop = self._make_linked_pair(name='Sammel Lokal', public_fields=empty_cultivation)
        Crop.objects.filter(pk=crop.pk).update(
            cultivation_types=['pre_cultivation'], cultivation_type='pre_cultivation',
        )
        self._bump_public_crop(pub, notes='Only a note changed in the library.')

        item = self._preview([crop.pk]).json()['items'][0]

        self.assertNotIn('cultivation', [group['group'] for group in item['groups']])

    def test_library_removal_without_baseline_keeps_the_local_value(self) -> None:
        pub, crop = self._make_linked_pair(
            name='Sammel Ohne Basis', public_fields={'expected_yield': 4.0}, create_baseline=False,
        )
        PublicCropRevision.objects.filter(public_crop=pub).delete()
        PublicCrop.objects.filter(pk=pub.pk).update(version=2, expected_yield=None)

        preview = self._preview([crop.pk]).json()
        groups = {group['group']: group for group in preview['items'][0]['groups']}
        self.assertEqual(groups['expected_yield']['classification'], 'conflict')
        self.assertEqual(groups['expected_yield']['conflict_reason'], 'missing_baseline')

        apply_res = self._apply([crop.pk], preview['preview_token'])
        self.assertEqual(apply_res.status_code, 200, apply_res.json())
        crop.refresh_from_db()
        self.assertEqual(crop.expected_yield, Decimal('4.0'))

    def test_change_only_on_a_pinned_field_is_already_up_to_date(self) -> None:
        # "QA Sammel Fest": a library change to a pinned field triggers no notice.
        pub, crop = self._make_linked_pair(
            name='Sammel Fest', pinned_fields=['growth_duration_pre_cultivation_days'],
        )
        self._bump_public_crop(pub, growth_duration_days=75)

        preview = self._preview([crop.pk]).json()

        self.assertEqual(preview['items'][0]['status'], 'up_to_date')
        self.assertEqual(preview['summary']['up_to_date_count'], 1)
        self.assertEqual(preview['summary']['protected_pin_count'], 0)

    def test_bulk_update_with_kultur_and_sorte_sharing_entry_updates_only_selected(self) -> None:
        pub, kultur = self._make_linked_pair(name='Tomate Shared2830')
        sorte = Crop.objects.create(
            project=self.project,
            crop_species=pub.crop_species,
            name=pub.name,
            variety='Roma',
            source_public_crop=pub,
            derived_from_public_crop=pub,
            source_public_version=1,
            growth_duration_days=60,
            harvest_duration_days=30,
            expected_yield=4.0,
        )
        self._bump_public_crop(pub, growth_duration_days=82)
        sorte_revisions_before = EntityRevision.objects.filter(
            entity_type='crop', object_id=sorte.pk,
        ).count()

        preview = self._preview([kultur.pk]).json()
        apply_res = self._apply([kultur.pk], preview['preview_token'])
        self.assertEqual(apply_res.status_code, 200, apply_res.json())

        kultur.refresh_from_db()
        sorte.refresh_from_db()
        self.assertEqual(kultur.growth_duration_days, 82)
        self.assertEqual(kultur.source_public_version, pub.version)
        self.assertEqual(sorte.growth_duration_days, 60)
        self.assertEqual(sorte.source_public_version, 1)
        self.assertEqual(
            EntityRevision.objects.filter(entity_type='crop', object_id=sorte.pk).count(),
            sorte_revisions_before,
        )

    def test_one_out_of_range_entry_blocks_only_its_field(self) -> None:
        """A library value the crop ranges refuse is not pullable (#1252).

        Coordinator decision 2026-12-24: the field is skipped and reported, the
        project keeps its value, every other field and crop still pulls.
        """
        pub_bad, crop_bad = self._make_linked_pair(name='Legacy Bean')
        self._bump_public_crop(pub_bad, harvest_duration_days=40)
        PublicCrop.objects.filter(pk=pub_bad.pk).update(growth_duration_pre_cultivation_days=4000)
        pub_ok, crop_ok = self._make_linked_pair(name='Healthy Pea')
        self._bump_public_crop(pub_ok, growth_duration_days=75)

        preview = self._preview([crop_bad.pk, crop_ok.pk])

        self.assertEqual(preview.status_code, 200, preview.json())
        by_id = {item['crop_id']: item for item in preview.json()['items']}
        blocked = {
            change['field']: change['pull_blocked_reason']
            for group in by_id[crop_bad.pk]['groups'] for change in group['changes']
        }
        self.assertEqual(blocked[GROWTH_FIELD], 'library_value_out_of_range')
        self.assertIsNone(blocked['harvest_duration_days'])

        applied = self._apply(
            [crop_bad.pk, crop_ok.pk], preview.json()['preview_token'],
            conflict_strategy='take_library',
        )

        self.assertEqual(applied.status_code, 200, applied.json())
        result = applied.json()
        outcomes = {o['crop_id']: o for o in result['outcomes']}
        self.assertEqual(outcomes[crop_bad.pk]['status'], 'updated')
        self.assertEqual(outcomes[crop_bad.pk]['applied_groups'], ['harvest_duration_days'])
        self.assertEqual(outcomes[crop_bad.pk]['blocked_fields'], [GROWTH_FIELD])
        self.assertEqual(outcomes[crop_ok.pk]['applied_groups'], [GROWTH_FIELD])
        self.assertEqual(outcomes[crop_ok.pk]['blocked_fields'], [])
        self.assertEqual(result['applied_safe_updates'], 2)
        self.assertEqual(result['blocked_fields_count'], 1)
        crop_bad.refresh_from_db()
        crop_ok.refresh_from_db()
        self.assertEqual(
            (crop_bad.growth_duration_days, crop_bad.harvest_duration_days), (60, 40),
        )
        self.assertTrue(crop_bad.is_modified_from_source)
        self.assertEqual(crop_ok.growth_duration_days, 75)

    def test_blocked_only_field_with_kept_conflict_is_skipped_and_counted_separately(self) -> None:
        pub, crop = self._make_linked_pair(
            name='Blocked Only Bean',
            public_fields={'notes': 'Baseline note'},
            local_overrides={'notes': 'Local note'},
        )
        self._bump_public_crop(pub, notes='Library note')
        PublicCrop.objects.filter(pk=pub.pk).update(growth_duration_pre_cultivation_days=4000)

        preview = self._preview([crop.pk])
        self.assertEqual(preview.status_code, 200, preview.json())

        applied = self._apply(
            [crop.pk], preview.json()['preview_token'],
            conflict_strategy='keep_local',
        )
        self.assertEqual(applied.status_code, 200, applied.json())
        result = applied.json()
        self.assertEqual(result['updated_count'], 0)
        self.assertEqual(result['skipped_count'], 1)
        self.assertEqual(result['applied_safe_updates'], 0)
        self.assertEqual(result['blocked_fields_count'], 1)
        outcome = result['outcomes'][0]
        self.assertEqual(outcome['status'], 'skipped')
        self.assertEqual(outcome['applied_groups'], [])
        self.assertEqual(outcome['blocked_fields'], ['growth_duration_pre_cultivation_days'])
        self.assertEqual(outcome['kept_local_groups'], ['notes'])
        crop.refresh_from_db()
        self.assertEqual(crop.growth_duration_days, 60)
        self.assertEqual(crop.notes, 'Local note')

    def test_only_moving_the_synced_version_is_no_update(self) -> None:
        """A crop whose only change is skipped is not reported as updated (#3366)."""
        pub, crop = self._make_linked_pair(name='Only Blocked Bean')
        self._bump_public_crop(pub, growth_duration_pre_cultivation_days=4000)
        safe_pub, safe = self._make_linked_pair(name='Safe Bean')
        self._bump_public_crop(safe_pub, harvest_duration_days=33)

        preview = self._preview([crop.pk, safe.pk]).json()
        writes = {
            item['crop_id']: any(group['writes_library_value'] for group in item['groups'])
            for item in preview['items']
        }
        self.assertEqual(writes, {crop.pk: False, safe.pk: True})
        result = self._apply([crop.pk, safe.pk], preview['preview_token']).json()

        self.assertEqual(result['updated_count'], 1)
        self.assertEqual(result['skipped_count'], 1)
        outcomes = {outcome['crop_id']: outcome for outcome in result['outcomes']}
        self.assertEqual(outcomes[crop.pk]['status'], 'skipped')
        self.assertEqual(outcomes[crop.pk]['reason'], 'blocked')

    def test_preview_counts_leave_out_values_the_update_skips(self) -> None:
        """The preview announces only what applying then writes (#3236)."""
        pub_both, crop_both = self._make_linked_pair(name='Both Bean')
        self._bump_public_crop(pub_both, growth_duration_days=75, harvest_duration_days=40)
        pub_part, crop_part = self._make_linked_pair(name='Partly Pea')
        self._bump_public_crop(pub_part, harvest_duration_days=45, row_spacing_m=0.4)
        PublicCrop.objects.filter(pk=pub_part.pk).update(growth_duration_pre_cultivation_days=4000)
        pub_fill, crop_fill = self._make_linked_pair(
            name='Fill Fennel', public_fields={'growth_duration_pre_cultivation_days': None},
        )
        self._bump_public_crop(pub_fill, harvest_duration_days=50)
        PublicCrop.objects.filter(pk=pub_fill.pk).update(growth_duration_pre_cultivation_days=4000)
        pub_conflict, crop_conflict = self._make_linked_pair(
            name='Conflict Chard', local_overrides={'growth_duration_pre_cultivation_days': 90},
        )
        self._bump_public_crop(pub_conflict, notes='Library note')
        PublicCrop.objects.filter(pk=pub_conflict.pk).update(
            growth_duration_pre_cultivation_days=4000,
        )
        crop_ids = [crop_both.pk, crop_part.pk, crop_fill.pk, crop_conflict.pk]

        preview = self._preview(crop_ids)

        self.assertEqual(preview.status_code, 200, preview.json())
        summary = preview.json()['summary']
        self.assertEqual(summary['safe_update_count'], 4)
        self.assertEqual(summary['safe_fill_count'], 2)  # row spacing and note
        # A blocked conflict stays listed: it can still be kept or pinned.
        self.assertEqual(summary['conflict_count'], 1)
        by_id = {item['crop_id']: item for item in preview.json()['items']}
        self.assertEqual(by_id[crop_part.pk]['safe_update_count'], 1)
        self.assertEqual(by_id[crop_fill.pk]['safe_fill_count'], 0)

        applied = self._apply(crop_ids, preview.json()['preview_token'])

        self.assertEqual(applied.status_code, 200, applied.json())
        self.assertEqual(applied.json()['applied_safe_updates'], summary['safe_update_count'])
        self.assertEqual(applied.json()['applied_safe_fills'], summary['safe_fill_count'])

    def test_partly_blocked_group_still_counts_as_an_update(self) -> None:
        pub, crop = self._make_linked_pair(
            name='Sprouting Spinach',
            public_fields={'germination_days_min': 5, 'germination_days_max': 10},
        )
        self._bump_public_crop(pub, germination_days_min=6, germination_days_max=12)

        # No grouped field has a value range today, so block one member directly.
        with patch(
            'farm.services.public_crop_bulk_update.library_pull_blocked_reason',
            side_effect=lambda _crop, field, _value: (
                'library_value_out_of_range' if field == 'germination_days_max' else None
            ),
        ):
            preview = self._preview([crop.pk])
            summary = preview.json()['summary']
            applied = self._apply([crop.pk], preview.json()['preview_token'])

        self.assertEqual(summary['safe_update_count'], 1)
        self.assertEqual(applied.json()['applied_safe_updates'], 1)
        crop.refresh_from_db()
        self.assertEqual((crop.germination_days_min, crop.germination_days_max), (6, 10))
