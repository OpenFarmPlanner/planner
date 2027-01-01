"""Growth durations per cultivation type and the note on a missing one (#3500).

The cases are shared with ``frontend/src/__tests__/growthDurationTypes.test.ts``.
"""

import json
from datetime import date
from pathlib import Path
from typing import Any

from accounts.consent import record_acceptance
from accounts.models import DocumentConsent
from accounts.trust import grant_established_trust
from crops.models import CropSpecies
from farm.history.project_restore import capture_project_state, record_project_checkpoint
from farm.history.records import _serialize_instance
from farm.models import (
    Crop,
    CropGrowingMethod,
    EntityRevision,
    PlantingPlan,
    PublicCrop,
    Season,
)
from farm.services.crop_import.spreadsheet import compute_crop_diff
from farm.services.growing_methods import missing_growth_duration_type, resolve_plan_crop_field
from farm.services.public_crops import (
    ensure_public_crop_revision,
    public_crop_field_changes,
)
from farm.tests.api_base import ProjectApiTestCase

FIXTURES = Path(__file__).resolve().parents[3] / 'tests' / 'fixtures'
CASES = json.loads((FIXTURES / 'growth_duration_types.json').read_text(encoding='utf-8'))['cases']
PLANS_URL = '/openfarmplanner/api/planting-plans/'
CROPS_URL = '/openfarmplanner/api/crops/'
PLANTED_FIELD = 'growth_duration_pre_cultivation_days'
SOWN_FIELD = 'growth_duration_direct_sowing_days'
SOWN = {'cultivation_types': ['direct_sowing'], 'cultivation_type': 'direct_sowing'}
BOTH = {
    'cultivation_types': ['pre_cultivation', 'direct_sowing'],
    'cultivation_type': 'pre_cultivation',
}
SOWN_FIRST = {
    'cultivation_types': ['direct_sowing', 'pre_cultivation'],
    'cultivation_type': 'direct_sowing',
}
TRANSPLANTED = {'cultivation_types': ['pre_cultivation'], 'cultivation_type': 'pre_cultivation'}


class MissingGrowthDurationTypeTest(ProjectApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )

    def _plan(self, crop: Crop, **values: object) -> PlantingPlan:
        return PlantingPlan(
            project=self.project, season=self.season, bed=self.bed, crop=crop,
            **{'planting_date': date(2026, 5, 4), **values},
        )

    def _crop(self, number: int, case: dict) -> Crop:
        general = case.get('general_crop')
        name = f'Duration crop {number}'
        if general is None:
            return Crop.objects.create(project=self.project, name=name, **case['crop'])
        owner = Crop.objects.create(project=self.project, name=name, **general)
        return Crop.objects.create(
            project=self.project, name=name, variety='Variety', general_crop=owner, **case['crop'],
        )

    def test_shared_cases(self) -> None:
        for number, case in enumerate(CASES):
            crop = self._crop(number, case)
            method = case.get('method') and CropGrowingMethod.objects.create(
                crop=crop, name='Method', position=0, **case['method'],
            )
            values = {
                field: date.fromisoformat(value)
                if field.endswith('_date') and value else value
                for field, value in case.get('plan', {}).items()
            }
            for cultivation_type, expected in case['expected'].items():
                with self.subTest(case['name'], cultivation_type=cultivation_type):
                    plan = self._plan(
                        crop, cultivation_type=cultivation_type, growing_method=method or None,
                        **values,
                    )
                    self.assertEqual(missing_growth_duration_type(plan), expected)
                    if 'days' in case:
                        self.assertEqual(
                            resolve_plan_crop_field(plan, 'growth_duration_days'),
                            case['days'][cultivation_type],
                        )

    def test_a_plan_without_a_crop_has_no_note(self) -> None:
        plan = PlantingPlan(
            project=self.project, season=self.season, bed=self.bed,
            cultivation_type='direct_sowing', planting_date=date(2026, 5, 4),
        )
        self.assertIsNone(missing_growth_duration_type(plan))

    def test_the_plan_detail_names_the_missing_type_and_keeps_the_dates(self) -> None:
        crop = Crop.objects.create(
            project=self.project, name='Lettuce', growth_duration_days=60, **TRANSPLANTED,
        )
        plan = self._plan(crop, cultivation_type='direct_sowing')
        plan.save()
        url = f'{PLANS_URL}{plan.pk}/'

        data = self.client.get(url).data
        self.assertEqual(data['missing_growth_duration_type'], 'direct_sowing')
        self.assertEqual(str(data['harvest_date']), '2026-07-03')
        # The list stays as it was; the table decides from the crops it already has.
        listed = self.client.get(PLANS_URL).data['results'][0]
        self.assertNotIn('missing_growth_duration_type', listed)

        method = CropGrowingMethod.objects.create(
            crop=crop, name='Sown', position=0, cultivation_type='direct_sowing',
            growth_duration_days=75,
        )
        response = self.client.patch(url, {'growing_method': method.pk}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        data = self.client.get(url).data
        self.assertIsNone(data['missing_growth_duration_type'])
        self.assertEqual(str(data['harvest_date']), '2026-07-18')


class GrowthDurationPerTypeCase(ProjectApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )

    def _crop(self, name: str = 'Spinach', **values: Any) -> Crop:
        return Crop.objects.create(project=self.project, name=name, **values)

    def _plan(self, crop: Crop, cultivation_type: str, **values: Any) -> PlantingPlan:
        return PlantingPlan.objects.create(
            project=self.project, season=self.season, bed=self.bed, crop=crop,
            cultivation_type=cultivation_type, **{'planting_date': date(2027, 4, 1), **values},
        )

    def _patch(self, crop: Crop, **values: Any) -> dict[str, Any]:
        response = self.client.patch(f'{CROPS_URL}{crop.pk}/', values, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def _durations(self, crop: Crop) -> tuple[int | None, int | None]:
        crop.refresh_from_db()
        return crop.growth_duration_pre_cultivation_days, crop.growth_duration_direct_sowing_days


class PlanDatesPerTypeTest(GrowthDurationPerTypeCase):
    def test_each_type_counts_with_its_own_duration(self) -> None:
        crop = self._crop(**BOTH, **{PLANTED_FIELD: 52, SOWN_FIELD: 66})

        for cultivation_type, harvest in (
            ('direct_sowing', date(2027, 6, 6)),
            ('pre_cultivation', date(2027, 5, 23)),
            ('purchased_transplant', date(2027, 5, 23)),
        ):
            with self.subTest(cultivation_type=cultivation_type):
                plan = self._plan(crop, cultivation_type)
                self.assertEqual(plan.harvest_date, harvest)

    def test_adding_the_missing_duration_moves_plans_and_one_restore_brings_them_back(self) -> None:
        crop = self._crop(**BOTH, **{PLANTED_FIELD: 52}, harvest_duration_days=10)
        sown = self._plan(crop, 'direct_sowing')
        planted = self._plan(crop, 'pre_cultivation')
        fixed = self._plan(
            crop, 'direct_sowing', harvest_date=date(2027, 7, 1), harvest_date_is_explicit=True,
        )
        before = EntityRevision.objects.filter(entity_type='crop', object_id=crop.pk).latest('pk')
        self.assertEqual(sown.harvest_date, date(2027, 5, 23))
        self.assertEqual(missing_growth_duration_type(sown), 'direct_sowing')

        self._patch(crop, **{SOWN_FIELD: 66})

        for plan in (sown, planted, fixed):
            plan.refresh_from_db()
        self.assertEqual(
            (sown.harvest_date, sown.harvest_end_date), (date(2027, 6, 6), date(2027, 6, 16)),
        )
        self.assertIsNone(missing_growth_duration_type(sown))
        self.assertEqual(planted.harvest_date, date(2027, 5, 23))
        self.assertEqual(fixed.harvest_date, date(2027, 7, 1))

        restored = self.client.post(
            f'{CROPS_URL}{crop.pk}/restore/', {'history_id': before.pk}, format='json',
        )

        self.assertEqual(restored.status_code, 200, restored.data)
        self.assertEqual(self._durations(crop), (52, None))
        for plan in (sown, planted, fixed):
            plan.refresh_from_db()
        self.assertEqual(
            (sown.harvest_date, sown.harvest_end_date), (date(2027, 5, 23), date(2027, 6, 2)),
        )
        self.assertEqual(planted.harvest_date, date(2027, 5, 23))
        self.assertEqual(fixed.harvest_date, date(2027, 7, 1))

    def test_a_general_crops_new_duration_moves_the_plans_of_its_varieties(self) -> None:
        general = self._crop(**BOTH, **{PLANTED_FIELD: 52})
        variety = self._crop(variety='Matador', general_crop=general, **{PLANTED_FIELD: 58})
        plan = self._plan(variety, 'direct_sowing')
        self.assertEqual(plan.harvest_date, date(2027, 5, 29))

        self._patch(general, **{SOWN_FIELD: 66})

        plan.refresh_from_db()
        self.assertEqual(plan.harvest_date, date(2027, 6, 6))
        plan.crop.refresh_from_db()
        self.assertIsNone(missing_growth_duration_type(plan))


class GrowthDurationAliasTest(GrowthDurationPerTypeCase):
    """``growth_duration_days`` reads and writes the duration of the default type."""

    def test_a_new_crop_stores_it_for_its_default_type(self) -> None:
        for name, types, expected in (
            ('Planted', TRANSPLANTED, (60, None)), ('Sown', SOWN, (None, 60)),
            ('Both', BOTH, (60, None)), ('Sown first', SOWN_FIRST, (None, 60)),
            ('Without types', {}, (60, None)),
        ):
            with self.subTest(name):
                response = self.client.post(
                    CROPS_URL, {'name': name, 'growth_duration_days': 60, **types}, format='json',
                )
                self.assertEqual(response.status_code, 201, response.data)
                self.assertEqual(response.data['growth_duration_days'], 60)
                crop = Crop.objects.get(pk=response.data['id'])
                self.assertEqual(self._durations(crop), expected)

    def test_a_variety_without_types_uses_its_general_crops_default(self) -> None:
        general = self._crop(**SOWN_FIRST)
        variety = self._crop(variety='Matador', general_crop=general)

        data = self._patch(variety, growth_duration_days=61)

        self.assertEqual(data['growth_duration_days'], 61)
        self.assertEqual(self._durations(variety), (None, 61))

    def test_an_old_client_leaves_the_other_types_duration_alone(self) -> None:
        crop = self._crop(**BOTH, **{PLANTED_FIELD: 52, SOWN_FIELD: 66})

        self._patch(crop, growth_duration_days=55)
        self.assertEqual(self._durations(crop), (55, 66))
        self._patch(crop, growth_duration_days=None)
        self.assertEqual(self._durations(crop), (None, 66))

    def test_an_echoed_alias_is_no_edit(self) -> None:
        crop = self._crop(**BOTH, **{PLANTED_FIELD: 52, SOWN_FIELD: 66})

        # A full record sent back with one of its fields changed.
        self._patch(crop, **{'growth_duration_days': 52, PLANTED_FIELD: 50, SOWN_FIELD: 66})
        self.assertEqual(self._durations(crop), (50, 66))
        self._patch(crop, **{'growth_duration_days': 48, PLANTED_FIELD: 50, SOWN_FIELD: 66})
        self.assertEqual(self._durations(crop), (48, 66))

    def test_contradicting_values_are_refused(self) -> None:
        crop = self._crop(**BOTH, **{PLANTED_FIELD: 52})
        values = {'growth_duration_days': 60, PLANTED_FIELD: 61}

        updated = self.client.patch(f'{CROPS_URL}{crop.pk}/', values, format='json')
        created = self.client.post(CROPS_URL, {'name': 'Chard', **BOTH, **values}, format='json')

        for response in (updated, created):
            self.assertEqual(response.status_code, 400)
            self.assertIn('growth_duration_days', response.data['field_errors'])
        self.assertEqual(self._durations(crop), (52, None))

    def test_switching_the_default_type_keeps_each_duration_with_its_type(self) -> None:
        crop = self._crop(**BOTH, **{PLANTED_FIELD: 52, SOWN_FIELD: 66})

        data = self._patch(crop, **SOWN_FIRST, growth_duration_days=52)
        self.assertEqual(self._durations(crop), (52, 66))
        self.assertEqual(data['growth_duration_days'], 66)

        only_planted = self._crop('Chard', **BOTH, **{PLANTED_FIELD: 52})
        data = self._patch(only_planted, **SOWN_FIRST, growth_duration_days=52)
        self.assertEqual(self._durations(only_planted), (52, None))
        self.assertIsNone(data['growth_duration_days'])

    def test_an_old_form_replacing_the_only_type_keeps_the_duration_it_shows(self) -> None:
        crop = self._crop(**TRANSPLANTED, **{PLANTED_FIELD: 52})

        data = self._patch(crop, **SOWN, growth_duration_days=52)

        self.assertEqual(data['growth_duration_days'], 52)
        self.assertEqual(self._durations(crop), (52, 52))

    def test_a_type_taken_away_and_added_again_still_has_its_duration(self) -> None:
        crop = self._crop(**BOTH, **{PLANTED_FIELD: 52, SOWN_FIELD: 66})

        self.assertEqual(self._patch(crop, **SOWN)['growth_duration_days'], 66)
        self.assertEqual(self._durations(crop), (52, 66))
        self.assertEqual(self._patch(crop, **BOTH)['growth_duration_days'], 52)
        self.assertEqual(self._durations(crop), (52, 66))


class OldSnapshotTest(GrowthDurationPerTypeCase):
    """History written before the durations were split names only ``growth_duration_days``."""

    @staticmethod
    def _old(snapshot: dict[str, Any], days: int | None) -> dict[str, Any]:
        kept = {key: value for key, value in snapshot.items() if key not in (
            PLANTED_FIELD, SOWN_FIELD,
        )}
        return {**kept, 'growth_duration_days': days}

    def test_a_crop_version_restores_to_the_type_it_named(self) -> None:
        general = self._crop(**SOWN_FIRST, **{PLANTED_FIELD: 52, SOWN_FIELD: 66})
        variety = self._crop(variety='Matador', general_crop=general, **{PLANTED_FIELD: 58})
        for crop, days in ((general, 64), (variety, 70)):
            with self.subTest(variety=crop.variety):
                version = EntityRevision.objects.create(
                    project=self.project, entity_type='crop', object_id=crop.pk,
                    snapshot=self._old(_serialize_instance(crop), days),
                    action=EntityRevision.ACTION_UPDATED,
                )
                crop.notes = 'Changed later'
                crop.save()

                response = self.client.post(
                    f'{CROPS_URL}{crop.pk}/restore/', {'history_id': version.pk}, format='json',
                )

                self.assertEqual(response.status_code, 200, response.data)
                self.assertEqual(self._durations(crop), (None, days))

    def test_a_project_version_uses_the_types_of_that_version(self) -> None:
        general = self._crop(**SOWN)
        variety = self._crop(variety='Matador', general_crop=general)
        state = capture_project_state(self.project)
        rows = state['crop']
        for key, days in ((general.pk, 64), (variety.pk, 70)):
            rows[str(key)] = self._old(rows[str(key)], days)
        record_project_checkpoint(self.project, state)
        version = EntityRevision.objects.filter(project=self.project).latest('pk')
        Crop.objects.filter(pk=general.pk).update(**TRANSPLANTED)
        record_project_checkpoint(self.project, capture_project_state(self.project))

        response = self.client.post(
            '/openfarmplanner/api/history/project/restore/', {'history_id': version.pk},
            format='json',
        )

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(self._durations(general), (None, 64))
        self.assertEqual(self._durations(variety), (None, 70))


class GrowthDurationImportTest(GrowthDurationPerTypeCase):
    def _import(self, item: dict[str, Any]) -> Crop:
        response = self.client.post(f'{CROPS_URL}import/apply/', {
            'items': [item], 'confirm_updates': True,
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        return Crop.objects.get(project=self.project, name=item['name'])

    def test_a_file_with_both_durations_round_trips(self) -> None:
        item = {'name': 'Spinach', **BOTH, PLANTED_FIELD: 52, SOWN_FIELD: 66}

        crop = self._import(item)

        self.assertEqual(self._durations(crop), (52, 66))
        self.assertEqual(compute_crop_diff(crop, item, {}), [])
        self.assertEqual(
            [row['field'] for row in compute_crop_diff(crop, {**item, SOWN_FIELD: 70}, {})],
            [SOWN_FIELD],
        )
        self.assertEqual(self._durations(self._import({**item, SOWN_FIELD: 70})), (52, 70))

    def test_a_file_with_one_duration_keeps_the_other_types(self) -> None:
        self.assertEqual(
            self._durations(self._import({'name': 'Chard', 'growth_duration_days': 45, **SOWN})),
            (None, 45),
        )
        crop = self._crop(**BOTH, **{PLANTED_FIELD: 52, SOWN_FIELD: 66})

        self._import({'name': crop.name, 'growth_duration_days': 50})

        self.assertEqual(self._durations(crop), (50, 66))


class GrowthDurationLibraryTest(GrowthDurationPerTypeCase):
    """The library holds one duration, the one of the entry's default type."""

    def setUp(self) -> None:
        super().setUp()
        grant_established_trust(self.user)
        record_acceptance(self.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        self.species = CropSpecies.objects.create(
            name='Chard', status=CropSpecies.STATUS_PUBLISHED,
        )

    def _linked(
        self, entry_types: dict[str, Any], crop_types: dict[str, Any], *,
        planted: int | None, sown: int | None, shared: int,
    ) -> tuple[Crop, PublicCrop]:
        entry = PublicCrop.objects.create(
            name='Mangold', status=PublicCrop.STATUS_PUBLISHED, crop_species=self.species,
            created_by=self.user, growth_duration_days=shared, harvest_duration_days=30,
            **entry_types,
        )
        ensure_public_crop_revision(entry)
        crop = self._crop(
            'Mangold', crop_species=self.species, source_public_crop=entry,
            source_public_version=entry.version, harvest_duration_days=30,
            **crop_types, **{PLANTED_FIELD: planted, SOWN_FIELD: sown},
        )
        return crop, entry

    def _sync(self, crop: Crop, entry: PublicCrop, **fields: list[str]) -> None:
        entry.refresh_from_db()
        response = self.client.post(f'{CROPS_URL}{crop.pk}/public-sync/', {
            'public_crop_id': entry.pk, 'base_version': entry.version,
            'pull_fields': [], 'push_fields': [], 'pin_fields': [], **fields,
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)

    def test_a_second_duration_is_no_difference(self) -> None:
        crop, entry = self._linked(BOTH, BOTH, planted=52, sown=None, shared=52)

        self._patch(crop, **{SOWN_FIELD: 66})

        crop.refresh_from_db()
        self.assertEqual(public_crop_field_changes(crop, entry), [])
        self.assertFalse(crop.is_modified_from_source)

    def test_another_default_type_compares_the_entrys_type(self) -> None:
        crop, entry = self._linked(BOTH, SOWN_FIRST, planted=52, sown=66, shared=52)

        fields = {field for field, _local, _public in public_crop_field_changes(crop, entry)}

        self.assertNotIn('growth_duration_days', fields)

    def test_a_library_update_keeps_the_second_duration(self) -> None:
        for number, types in enumerate((BOTH, SOWN_FIRST)):
            with self.subTest(default=types['cultivation_type']):
                PublicCrop.objects.update(status=PublicCrop.STATUS_WITHDRAWN)
                Crop.objects.filter(name='Mangold').delete()
                crop, entry = self._linked(BOTH, types, planted=52, sown=66, shared=52)
                PublicCrop.objects.filter(pk=entry.pk).update(
                    version=2, growth_duration_days=48 + number,
                )

                self._sync(crop, entry, pull_fields=['growth_duration_days'])

                self.assertEqual(self._durations(crop), (48 + number, 66))

    def test_an_update_that_changes_the_type_writes_the_new_types_duration(self) -> None:
        crop, entry = self._linked(TRANSPLANTED, TRANSPLANTED, planted=52, sown=None, shared=52)
        PublicCrop.objects.filter(pk=entry.pk).update(version=2, growth_duration_days=66, **SOWN)

        self._sync(crop, entry, pull_fields=[
            'growth_duration_days', 'cultivation_types', 'cultivation_type',
        ])

        self.assertEqual(self._durations(crop), (52, 66))
        self.assertEqual(crop.growth_duration_days, 66)
        entry.refresh_from_db()
        self.assertEqual(public_crop_field_changes(crop, entry), [])

    def test_sharing_sends_the_duration_the_entrys_type_needs(self) -> None:
        crop, entry = self._linked(BOTH, SOWN_FIRST, planted=50, sown=66, shared=52)

        self._sync(crop, entry, push_fields=['growth_duration_days'])
        entry.refresh_from_db()
        self.assertEqual(entry.growth_duration_days, 50)

    def test_sharing_another_default_type_takes_its_duration_along(self) -> None:
        crop, entry = self._linked(TRANSPLANTED, SOWN_FIRST, planted=52, sown=66, shared=52)

        self._sync(crop, entry, push_fields=['cultivation_types', 'cultivation_type'])

        entry.refresh_from_db()
        proposal = entry.change_proposals.first()
        shared = proposal.proposed_data if proposal else {
            'cultivation_type': entry.cultivation_type,
            'growth_duration_days': entry.growth_duration_days,
        }
        self.assertEqual(
            (shared['cultivation_type'], shared['growth_duration_days']), ('direct_sowing', 66),
        )

    def test_publishing_shares_the_default_types_duration(self) -> None:
        crop = self._crop(
            'Chard', crop_species=self.species, harvest_duration_days=30,
            **SOWN_FIRST, **{PLANTED_FIELD: 52, SOWN_FIELD: 66},
        )
        published = self.client.post(f'{CROPS_URL}{crop.pk}/publish-public/', {
            'crop_species_id': self.species.pk, 'original_language_code': 'de',
            'publish_as_general': True, 'accepted_public_library_terms': True,
        }, format='json')
        self.assertIn(published.status_code, (200, 201), published.data)
        entry = PublicCrop.objects.get(crop_species=self.species)
        self.assertEqual(entry.growth_duration_days, 66)
        self.assertEqual(public_crop_field_changes(crop, entry), [])
