"""Integration tests for species-group (Sammelart) companions across farm workflows."""

from __future__ import annotations

from datetime import date

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from crops.models import CropSpecies, CropSpeciesTranslation
from farm.models import (
    Bed,
    Crop,
    CropCompanion,
    Field,
    Location,
    PlantingPlan,
    Project,
    ProjectMembership,
    PublicCrop,
)
from farm.projects.tabular_export import build_project_dataset
from farm.services.crop_companions import (
    TARGET_CROP,
    TARGET_SPECIES,
    CompanionNameResolver,
    apply_import_companions,
    apply_library_companions,
    library_companions,
    replace_library_companions,
)
from farm.services.public_crops import (
    PUBLISH_BLOCKER_SPECIES_GROUP_NOT_PUBLISHABLE,
    build_publishing_check_result,
)

User = get_user_model()
COMPANIONS_URL = '/api/crop-companions/'
PLANS_URL = '/api/planting-plans/'


class SpeciesGroupCompanionTestCase(TestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username='grower_sg', email='grower_sg@example.com', password='pw',
        )
        self.project = Project.objects.create(name='SG Hof', slug='sg-hof')
        ProjectMembership.objects.create(project=self.project, user=self.user, role='owner')
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.id)

        self.location = Location.objects.create(name='Acker', project=self.project)
        self.field = Field.objects.create(
            name='Feld 1', location=self.location, area_sqm=100, project=self.project,
        )
        self.bed = Bed.objects.create(
            name='Beet 1', field=self.field, area_sqm=10, project=self.project,
        )

        self.tomate_group = CropSpecies.objects.create(
            name='SG2 Tomate',
            scientific_name='Solanum lycopersicum',
            family='Solanaceae',
            status=CropSpecies.STATUS_PUBLISHED,
            is_species_group=True,
        )
        CropSpeciesTranslation.objects.create(
            species=self.tomate_group, language_code='de', common_name='SG2 Tomate',
        )
        CropSpeciesTranslation.objects.create(
            species=self.tomate_group, language_code='en', common_name='SG2 Tomato',
        )
        self.fleisch_sp = CropSpecies.objects.create(
            name='SG2 Fleischtomate',
            scientific_name='Solanum lycopersicum',
            family='Solanaceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        self.kirsch_sp = CropSpecies.objects.create(
            name='SG2 Kirschtomate',
            scientific_name='Solanum lycopersicum var. cerasiforme',
            family='Solanaceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        self.salat_tom_sp = CropSpecies.objects.create(
            name='SG2 Salattomate',
            scientific_name='Solanum lycopersicum (Salad Group)',
            family='Solanaceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        self.sossen_sp = CropSpecies.objects.create(
            name='SG2 Soßentomate',
            scientific_name='Solanum lycopersicum subsp. lycopersicum',
            family='Solanaceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        self.kartoffel_sp = CropSpecies.objects.create(
            name='SG2 Kartoffel',
            scientific_name='Solanum tuberosum',
            family='Solanaceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        self.pflueck_sp = CropSpecies.objects.create(
            name='SG2 Pflücksalat',
            scientific_name='Lactuca sativa var. crispa',
            family='Asteraceae',
            status=CropSpecies.STATUS_PUBLISHED,
        )
        self.beta_sp = CropSpecies.objects.create(
            name='SG2 Rote Bete',
            scientific_name='Beta vulgaris',
            family='Amaranthaceae',
            status=CropSpecies.STATUS_PUBLISHED,
            is_species_group=False,
        )

        self.pflueck = Crop.objects.create(
            project=self.project, name='Pflücksalat', crop_species=self.pflueck_sp,
            crop_family_id='Asteraceae',
        )
        self.fleisch = Crop.objects.create(
            project=self.project, name='Fleischtomate', crop_species=self.fleisch_sp,
            crop_family_id='Solanaceae',
        )
        self.kirsch = Crop.objects.create(
            project=self.project, name='Kirschtomate', crop_species=self.kirsch_sp,
            crop_family_id='Solanaceae',
        )
        self.salat_tom = Crop.objects.create(
            project=self.project, name='Salattomate', crop_species=self.salat_tom_sp,
            crop_family_id='Solanaceae',
        )
        self.sossen = Crop.objects.create(
            project=self.project, name='Soßentomate', crop_species=self.sossen_sp,
            crop_family_id='Solanaceae',
        )
        self.kartoffel = Crop.objects.create(
            project=self.project, name='Kartoffel', crop_species=self.kartoffel_sp,
            crop_family_id='Solanaceae',
        )

    def _plan(self, crop: Crop, start: date, end: date) -> PlantingPlan:
        return PlantingPlan.objects.create(
            project=self.project,
            crop=crop,
            bed=self.bed,
            planting_date=start,
            harvest_date=start,
            harvest_end_date=end,
            quantity=10,
        )

    def test_companion_api_accepts_flagged_species_group_and_rejects_unflagged(self) -> None:
        bad = self.client.post(COMPANIONS_URL, {
            'crop': self.pflueck.id,
            'companion_species': self.beta_sp.id,
            'kind': 'good',
        }, format='json')
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('companion_species', bad.data)

        ok = self.client.post(COMPANIONS_URL, {
            'crop': self.pflueck.id,
            'companion_species': self.tomate_group.id,
            'kind': 'good',
            'reason': 'pest_control',
        }, format='json', HTTP_ACCEPT_LANGUAGE='en')
        self.assertEqual(ok.status_code, status.HTTP_201_CREATED)
        self.assertEqual(ok.data['companion_species'], self.tomate_group.id)
        self.assertEqual(ok.data['companion_species_display_name'], 'SG2 Tomato')

        # Duplicate rejected
        dup = self.client.post(COMPANIONS_URL, {
            'crop': self.pflueck.id,
            'companion_species': self.tomate_group.id,
            'kind': 'bad',
        }, format='json')
        self.assertEqual(dup.status_code, status.HTTP_400_BAD_REQUEST)

        # Replace endpoint updates and preserves species group relation
        replace = self.client.put(f'{COMPANIONS_URL}replace/', {
            'crop': self.pflueck.id,
            'relations': [{
                'companion_species': self.tomate_group.id,
                'kind': 'good',
                'reason': 'soil',
                'notes': {'de': 'Gute Kombination'},
            }],
        }, format='json')
        self.assertEqual(replace.status_code, status.HTTP_200_OK)
        self.assertEqual(len(replace.data), 1)
        self.assertEqual(replace.data[0]['reason'], 'soil')

    def test_planting_plan_check_applies_group_to_all_members_and_enforces_precedence(self) -> None:
        # Pflücksalat: Solanaceae bad, Tomate group good, Soßentomate bad
        CropCompanion.objects.create(
            project=self.project, crop=self.pflueck, companion_family_id='Solanaceae',
            kind=CropCompanion.KIND_BAD, reason='shared_pests_diseases',
        )
        CropCompanion.objects.create(
            project=self.project, crop=self.pflueck, companion_species=self.tomate_group,
            kind=CropCompanion.KIND_GOOD, reason='pest_control',
        )
        first_c, second_c = sorted((self.pflueck, self.sossen), key=lambda c: c.id)
        CropCompanion.objects.create(
            project=self.project, crop=first_c, companion_crop=second_c,
            kind=CropCompanion.KIND_BAD, reason='competition',
        )

        start, end = date(2026, 5, 1), date(2026, 8, 31)
        pflueck_plan = self._plan(self.pflueck, start, end)

        # Narrow tomatoes (except Soßentomate) get GOOD via Tomate group, overriding Solanaceae BAD
        for member_crop in (self.fleisch, self.kirsch, self.salat_tom):
            plan = self._plan(member_crop, start, end)
            resp = self.client.get(f'{PLANS_URL}{plan.id}/', HTTP_ACCEPT_LANGUAGE='en')
            self.assertEqual(resp.status_code, status.HTTP_200_OK)
            matches = [
                f for f in resp.data['companion_findings']
                if f['other_plan_id'] == pflueck_plan.id
            ]
            self.assertEqual(len(matches), 1, member_crop.name)
            self.assertEqual(matches[0]['kind'], 'good', member_crop.name)
            self.assertEqual(matches[0]['via_species_group_id'], self.tomate_group.id)
            self.assertEqual(matches[0]['via_species_group_name'], 'SG2 Tomato')
            self.assertIsNone(matches[0]['via_family_key'])

        # Soßentomate gets ONLY crop-level BAD (overriding Tomate group GOOD)
        sossen_plan = self._plan(self.sossen, start, end)
        sossen_resp = self.client.get(f'{PLANS_URL}{sossen_plan.id}/')
        sossen_matches = [
            f for f in sossen_resp.data['companion_findings']
            if f['other_plan_id'] == pflueck_plan.id
        ]
        self.assertEqual(len(sossen_matches), 1)
        self.assertEqual(sossen_matches[0]['kind'], 'bad')
        self.assertIsNone(sossen_matches[0]['via_species_group_id'])
        self.assertIsNone(sossen_matches[0]['via_family_key'])

        # Kartoffel (Solanaceae, not Tomate) gets family-level BAD
        kartoffel_plan = self._plan(self.kartoffel, start, end)
        kartoffel_resp = self.client.get(f'{PLANS_URL}{kartoffel_plan.id}/')
        kartoffel_matches = [
            f for f in kartoffel_resp.data['companion_findings']
            if f['other_plan_id'] == pflueck_plan.id
        ]
        self.assertEqual(len(kartoffel_matches), 1)
        self.assertEqual(kartoffel_matches[0]['kind'], 'bad')
        self.assertEqual(kartoffel_matches[0]['via_family_key'], 'Solanaceae')
        self.assertIsNone(kartoffel_matches[0]['via_species_group_id'])

    def test_publishing_new_entry_on_flagged_group_blocked_existing_allowed(self) -> None:
        broad_tomate_crop = Crop.objects.create(
            project=self.project,
            name='SG2 Tomate',
            crop_species=self.tomate_group,
            crop_family_id='Solanaceae',
            growth_duration_days=70,
            harvest_duration_days=60,
        )
        checks = build_publishing_check_result(
            crop=broad_tomate_crop,
            crop_species_id=self.tomate_group.id,
            original_language_code='de',
            user=self.user,
            publish_as_general=True,
        )
        self.assertIn(PUBLISH_BLOCKER_SPECIES_GROUP_NOT_PUBLISHABLE, checks.blocking_reasons)
        self.assertFalse(checks.can_publish)

        # Existing entry owned by user on the flagged species stays updatable
        existing = PublicCrop.objects.create(
            name='SG2 Tomate',
            crop_species=self.tomate_group,
            status=PublicCrop.STATUS_PUBLISHED,
            created_by=self.user,
            original_language_code='de',
            growth_duration_days=70,
            harvest_duration_days=60,
        )
        broad_tomate_crop.source_public_crop = existing
        broad_tomate_crop.save(update_fields=['source_public_crop'])
        update_checks = build_publishing_check_result(
            crop=broad_tomate_crop,
            crop_species_id=self.tomate_group.id,
            original_language_code='de',
            user=self.user,
            publish_as_general=True,
        )
        self.assertNotIn(
            PUBLISH_BLOCKER_SPECIES_GROUP_NOT_PUBLISHABLE, update_checks.blocking_reasons,
        )

    def test_library_round_trip_and_sync_resolve_species_group_target(self) -> None:
        CropCompanion.objects.create(
            project=self.project,
            crop=self.pflueck,
            companion_species=self.tomate_group,
            kind=CropCompanion.KIND_GOOD,
            reason='pest_control',
            notes={'de': 'Aus Bibliothek'},
        )
        items, skipped = library_companions(self.pflueck)
        self.assertEqual(skipped, 0)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]['species'], self.tomate_group.id)

        # Import into another project creates companion_species even without a local Tomate crop
        other_project = Project.objects.create(name='Other SG', slug='other-sg')
        other_pflueck = Crop.objects.create(
            project=other_project, name='Pflücksalat', crop_species=self.pflueck_sp,
        )
        added = apply_library_companions(other_pflueck, items)
        self.assertEqual(added, 1)
        imported_rel = CropCompanion.objects.get(project=other_project, crop=other_pflueck)
        self.assertEqual(imported_rel.companion_species_id, self.tomate_group.id)
        self.assertIsNone(imported_rel.companion_crop_id)

        # Sync reports no changes when already aligned, and updates when entry changes
        self.assertFalse(replace_library_companions(other_pflueck, items))
        updated_items = [{**items[0], 'reason': 'soil'}]
        self.assertTrue(replace_library_companions(other_pflueck, updated_items))
        imported_rel.refresh_from_db()
        self.assertEqual(imported_rel.reason, 'soil')

    def test_spreadsheet_import_maps_flagged_name_to_group_even_with_matching_crop(self) -> None:
        # Older project also has a crop named "SG2 Tomate"
        Crop.objects.create(
            project=self.project, name='SG2 Tomate', crop_species=self.tomate_group,
        )
        resolver = CompanionNameResolver(self.project.id)
        for label in ('SG2 Tomate', 'SG2 Tomato', 'SG2 Tomate (alle Kulturarten)'):
            target = resolver.resolve(label, create=False)
            self.assertEqual(target.type, TARGET_SPECIES, label)
            self.assertEqual(target.species.id, self.tomate_group.id, label)

        report = apply_import_companions(
            self.project.id,
            [(self.pflueck, {'good_companions': [{'name': 'SG2 Tomate', 'note': 'Importiert'}]})],
            language='de',
        )
        self.assertEqual(report.created, 1)
        self.assertEqual(report.unresolved, [])
        rel = CropCompanion.objects.get(project=self.project, crop=self.pflueck)
        self.assertEqual(rel.companion_species_id, self.tomate_group.id)
        self.assertIsNone(rel.companion_crop_id)

        # Tabular export includes companion_species_id
        dataset = build_project_dataset(self.project)
        cols = [col['key'] for col in dataset['domains']['crop_companion']['columns']]
        self.assertIn('companion_species_id', cols)

    def test_exact_crop_name_wins_over_group_matched_by_stripped_suffix(self) -> None:
        rispe = Crop.objects.create(
            project=self.project, name='SG2 Tomate (Rispe)', crop_species=self.fleisch_sp,
        )
        resolver = CompanionNameResolver(self.project.id)
        crop_target = resolver.resolve('SG2 Tomate (Rispe)', create=False)
        self.assertEqual(crop_target.type, TARGET_CROP)
        self.assertEqual(crop_target.crop.id, rispe.id)
        # Without a crop of that exact name the editor label still means the group.
        group_target = resolver.resolve('SG2 Tomate (alle Kulturarten)', create=False)
        self.assertEqual(group_target.type, TARGET_SPECIES)
        self.assertEqual(group_target.species.id, self.tomate_group.id)

    def test_pending_crop_row_wins_over_group_matched_by_stripped_suffix(self) -> None:
        # The crop only exists as a row of the import file (preview, create=False).
        resolver = CompanionNameResolver(self.project.id, extra_names=['SG2 Tomate (Rispe)'])
        target = resolver.resolve('SG2 Tomate (Rispe)', create=False)
        self.assertEqual(target.type, TARGET_CROP)
        self.assertIsNone(target.crop)
        self.assertIsNone(target.species)
        # Names that are not rows of the file still mean the group.
        group_target = resolver.resolve('SG2 Tomate (alle Kulturarten)', create=False)
        self.assertEqual(group_target.type, TARGET_SPECIES)
        self.assertEqual(group_target.species.id, self.tomate_group.id)

    def test_library_view_prefers_crop_pair_over_group_on_the_same_species(self) -> None:
        broad = Crop.objects.create(
            project=self.project, name='SG2 Tomate', crop_species=self.tomate_group,
        )
        # Group relation first, crop pair second: insertion order must not decide.
        CropCompanion.objects.create(
            project=self.project, crop=self.pflueck, companion_species=self.tomate_group,
            kind=CropCompanion.KIND_GOOD, reason='pest_control',
        )
        first_c, second_c = sorted((self.pflueck, broad), key=lambda c: c.id)
        CropCompanion.objects.create(
            project=self.project, crop=first_c, companion_crop=second_c,
            kind=CropCompanion.KIND_BAD, reason='competition',
        )
        items, skipped = library_companions(self.pflueck)
        self.assertEqual(skipped, 0)
        tomato_items = [item for item in items if item['species'] == self.tomate_group.id]
        self.assertEqual(len(tomato_items), 1)
        self.assertEqual(tomato_items[0]['kind'], 'bad')
        self.assertEqual(tomato_items[0]['reason'], 'competition')

    def test_history_restore_turns_relation_to_unflagged_species_into_free_text(self) -> None:
        from farm.history.project_restore import capture_project_state, record_project_checkpoint
        from farm.models import EntityRevision

        ProjectMembership.objects.filter(project=self.project, user=self.user).update(role='admin')
        relation = CropCompanion.objects.create(
            project=self.project, crop=self.pflueck, companion_species=self.tomate_group,
            kind=CropCompanion.KIND_GOOD, reason='soil', notes={'de': 'Alte Notiz'},
        )
        record_project_checkpoint(self.project, capture_project_state(self.project))
        version = EntityRevision.objects.filter(project=self.project).latest('pk')
        # The relation is removed and a moderator then removes the flag (no dependents left).
        relation.delete()
        self.tomate_group.is_species_group = False
        self.tomate_group.save(update_fields=['is_species_group'])
        record_project_checkpoint(self.project, capture_project_state(self.project))

        response = self.client.post(
            '/api/history/project/restore/', {'history_id': version.pk}, format='json',
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)

        restored = CropCompanion.objects.get(project=self.project, crop=self.pflueck)
        self.assertIsNone(restored.companion_species_id)
        self.assertEqual(restored.companion_text, 'SG2 Tomate')
        self.assertEqual(restored.kind, CropCompanion.KIND_GOOD)
        self.assertEqual(restored.notes, {'de': 'Alte Notiz'})

        # The restored neighbour list can be saved again as it is.
        listed = self.client.get(f'{COMPANIONS_URL}?crop={self.pflueck.id}')
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        replace = self.client.put(f'{COMPANIONS_URL}replace/', {
            'crop': self.pflueck.id,
            'relations': [{
                'companion_text': restored.companion_text,
                'kind': restored.kind,
                'reason': restored.reason,
                'notes': restored.notes,
            }],
        }, format='json')
        self.assertEqual(replace.status_code, status.HTTP_200_OK, replace.content)

    def test_history_restore_keeps_relation_to_a_still_flagged_group(self) -> None:
        from farm.history.restore import _with_legacy_snapshot_fields

        snapshot = {
            'id': 1, 'project_id': self.project.id, 'crop_id': self.pflueck.id,
            'companion_crop_id': None, 'companion_species_id': self.tomate_group.id,
            'companion_family_id': None, 'companion_text': '', 'kind': 'good',
            'reason': 'other', 'note': '', 'notes': {},
        }
        upgraded = _with_legacy_snapshot_fields(CropCompanion, snapshot)
        self.assertEqual(upgraded['companion_species_id'], self.tomate_group.id)
        self.assertEqual(upgraded['companion_text'], '')
