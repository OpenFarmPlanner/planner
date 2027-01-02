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
from crops.permissions import grant_public_library_moderator_access
from farm.history.project_restore import capture_project_state, record_project_checkpoint
from farm.history.records import _serialize_instance
from farm.models import (
    Crop,
    CropGrowingMethod,
    EntityRevision,
    PlantingPlan,
    PublicCrop,
    PublicCropChangeProposal,
    Season,
    Task,
)
from farm.services.crop_import.spreadsheet import compute_crop_diff
from farm.services.growing_methods import missing_growth_duration_type, resolve_plan_crop_field
from farm.services.public_crop_proposals import (
    approve_change_proposal,
    edit_proposal_base,
    review_change_proposal,
)
from farm.services.public_crops import (
    ensure_public_crop_revision,
    get_public_required_field_gaps,
    has_pending_public_crop_update,
    public_crop_field_changes,
    update_public_crop_directly,
)
from farm.tests.api_base import ProjectApiTestCase

FIXTURES = Path(__file__).resolve().parents[3] / 'tests' / 'fixtures'
CASES = json.loads((FIXTURES / 'growth_duration_types.json').read_text(encoding='utf-8'))['cases']
PLANS_URL = '/openfarmplanner/api/planting-plans/'
CROPS_URL = '/openfarmplanner/api/crops/'
PUBLIC_CROPS_URL = '/openfarmplanner/api/public-crops/'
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

    def _durations(self, crop: Crop | PublicCrop) -> tuple[int | None, int | None]:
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


class ChangedCultivationTypeTest(GrowthDurationPerTypeCase):
    """A saved plan follows the duration of its new cultivation type (#3596)."""

    def setUp(self) -> None:
        super().setUp()
        self.crop = self._crop(
            'Kohlrabi', **BOTH, **{PLANTED_FIELD: 52, SOWN_FIELD: 66}, harvest_duration_days=10,
        )

    def _change(self, plan: PlantingPlan, cultivation_type: str, **values: Any) -> dict[str, Any]:
        response = self.client.patch(
            f'{PLANS_URL}{plan.pk}/', {'cultivation_type': cultivation_type, **values},
            format='json',
        )
        self.assertEqual(response.status_code, 200, response.data)
        plan.refresh_from_db()
        return response.data

    def _harvest(self, plan: PlantingPlan) -> tuple[date | None, date | None]:
        return plan.harvest_date, plan.harvest_end_date

    def test_saving_another_type_stores_its_harvest_dates_and_back(self) -> None:
        plan = self._plan(self.crop, 'pre_cultivation')

        for cultivation_type, expected in (
            ('direct_sowing', (date(2027, 6, 6), date(2027, 6, 16))),
            ('pre_cultivation', (date(2027, 5, 23), date(2027, 6, 2))),
        ):
            with self.subTest(cultivation_type=cultivation_type):
                plan.cultivation_type = cultivation_type
                plan.save()
                plan.refresh_from_db()
                self.assertEqual(self._harvest(plan), expected)
                self.assertEqual(
                    (plan.operational_harvest_start_date, plan.operational_harvest_end_date),
                    expected,
                )

    def test_the_api_returns_the_new_harvest_dates(self) -> None:
        plan = self._plan(self.crop, 'pre_cultivation')

        data = self._change(plan, 'direct_sowing')

        self.assertEqual(
            (str(data['harvest_date']), str(data['harvest_end_date'])),
            ('2027-06-06', '2027-06-16'),
        )
        self.assertEqual(str(self._change(plan, 'pre_cultivation')['harvest_date']), '2027-05-23')

    def test_a_fixed_start_of_harvest_stays(self) -> None:
        plan = self._plan(
            self.crop, 'pre_cultivation',
            harvest_date=date(2027, 7, 1), harvest_date_is_explicit=True,
        )

        self._change(plan, 'direct_sowing')

        self.assertTrue(plan.harvest_date_is_explicit)
        self.assertEqual(self._harvest(plan), (date(2027, 7, 1), date(2027, 7, 11)))

    def test_a_restored_calculated_date_uses_the_new_type(self) -> None:
        plan = self._plan(
            self.crop, 'pre_cultivation',
            harvest_date=date(2027, 7, 1), harvest_date_is_explicit=True,
        )

        self._change(plan, 'direct_sowing', planned_harvest_start_date=None)

        self.assertFalse(plan.harvest_date_is_explicit)
        self.assertEqual(self._harvest(plan), (date(2027, 6, 6), date(2027, 6, 16)))

    def test_a_fixed_end_before_the_new_types_harvest_start_is_refused(self) -> None:
        plan = self._plan(self.crop, 'pre_cultivation')

        response = self.client.patch(f'{PLANS_URL}{plan.pk}/', {
            'cultivation_type': 'direct_sowing', 'planned_harvest_end_date': '2027-05-30',
        }, format='json')

        self.assertEqual(response.status_code, 400, response.data)
        plan.refresh_from_db()
        self.assertEqual(plan.cultivation_type, 'pre_cultivation')

    def test_a_type_whose_harvest_starts_after_the_fixed_end_is_refused(self) -> None:
        plan = self._plan(
            self.crop, 'pre_cultivation',
            harvest_end_date=date(2027, 5, 30), harvest_end_date_is_explicit=True,
        )

        response = self.client.patch(
            f'{PLANS_URL}{plan.pk}/', {'cultivation_type': 'direct_sowing'}, format='json',
        )

        self.assertEqual(response.status_code, 400, response.data)
        self.assertEqual(response.data['code'], 'planned_harvest_wrong_order')
        plan.refresh_from_db()
        self.assertEqual(plan.cultivation_type, 'pre_cultivation')
        self.assertEqual(self._harvest(plan), (date(2027, 5, 23), date(2027, 5, 30)))

    def test_the_open_harvest_task_follows(self) -> None:
        response = self.client.post(PLANS_URL, {
            'crop': self.crop.pk, 'bed': self.bed.pk, 'season': self.season.pk,
            'planting_date': '2027-04-01', 'cultivation_type': 'pre_cultivation',
        }, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        plan = PlantingPlan.objects.get(pk=response.data['id'])
        task = Task.objects.get(planting_plan=plan, source_key__contains='harvest_start')
        self.assertEqual(task.due_date, date(2027, 5, 23))

        self._change(plan, 'direct_sowing')

        task.refresh_from_db()
        self.assertEqual(task.due_date, date(2027, 6, 6))

    def test_types_sharing_a_duration_move_nothing(self) -> None:
        single = self._crop(
            'Lettuce', **BOTH, **{PLANTED_FIELD: 52}, harvest_duration_days=10,
        )
        for crop, former, new in (
            (self.crop, 'pre_cultivation', 'purchased_transplant'),
            (single, 'pre_cultivation', 'direct_sowing'),
        ):
            with self.subTest(crop=crop.name, new=new):
                plan = self._plan(crop, former)

                self._change(plan, new)
                data = self.client.get(f'{PLANS_URL}{plan.pk}/').data

                self.assertEqual(self._harvest(plan), (date(2027, 5, 23), date(2027, 6, 2)))
                self.assertEqual(
                    data['missing_growth_duration_type'],
                    'direct_sowing' if new == 'direct_sowing' else None,
                )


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
    """A library entry holds both durations; each is compared, pulled and shared on its own."""

    def setUp(self) -> None:
        super().setUp()
        grant_established_trust(self.user)
        record_acceptance(self.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        self.species = CropSpecies.objects.create(
            name='Chard', status=CropSpecies.STATUS_PUBLISHED,
        )

    def _entry(self, types: dict[str, Any], planted: int | None, sown: int | None) -> PublicCrop:
        entry = PublicCrop.objects.create(
            name='Mangold', status=PublicCrop.STATUS_PUBLISHED, crop_species=self.species,
            created_by=self.user, harvest_duration_days=30,
            **types, **{PLANTED_FIELD: planted, SOWN_FIELD: sown},
        )
        ensure_public_crop_revision(entry)
        return entry

    def _linked(
        self, types: dict[str, Any], *,
        crop: tuple[int | None, int | None], entry: tuple[int | None, int | None],
        crop_types: dict[str, Any] | None = None,
    ) -> tuple[Crop, PublicCrop]:
        public_crop = self._entry(types, *entry)
        return self._crop(
            'Mangold', crop_species=self.species, source_public_crop=public_crop,
            source_public_version=public_crop.version, harvest_duration_days=30,
            **(crop_types or types), **{PLANTED_FIELD: crop[0], SOWN_FIELD: crop[1]},
        ), public_crop

    def _library_edit(self, entry: PublicCrop, **data: Any) -> None:
        update_public_crop_directly(public_crop=entry, user=self.user, data=data)
        entry.refresh_from_db()

    def _sync(self, crop: Crop, entry: PublicCrop, **fields: list[str]) -> None:
        entry.refresh_from_db()
        response = self.client.post(f'{CROPS_URL}{crop.pk}/public-sync/', {
            'public_crop_id': entry.pk, 'base_version': entry.version,
            'pull_fields': [], 'push_fields': [], 'pin_fields': [], **fields,
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)

    def _differences(self, crop: Crop, entry: PublicCrop) -> dict[str, tuple[Any, Any]]:
        crop = Crop.objects.get(pk=crop.pk)
        return {
            field: (local, public)
            for field, local, public in public_crop_field_changes(crop, entry)
        }

    def _has_update(self, crop: Crop) -> bool:
        return has_pending_public_crop_update(Crop.objects.get(pk=crop.pk))

    def test_importing_an_entry_brings_both(self) -> None:
        entry = self._entry(BOTH, 52, 66)

        response = self.client.post(
            f'{PUBLIC_CROPS_URL}{entry.pk}/import/', {}, format='json',
        )

        self.assertIn(response.status_code, (200, 201), response.data)
        crop = Crop.objects.get(source_public_crop=entry)
        self.assertEqual(self._durations(crop), (52, 66))
        self.assertEqual(self._differences(crop, entry), {})

    def test_an_update_brings_both_and_names_them_separately(self) -> None:
        crop, entry = self._linked(BOTH, crop=(52, 66), entry=(52, 66))
        self._library_edit(entry, **{PLANTED_FIELD: 48, SOWN_FIELD: 70})

        preview = self.client.get(f'{CROPS_URL}{crop.pk}/public-update/').data

        self.assertEqual(
            {row['field']: (row['local_value'], row['public_value']) for row in preview['changes']},
            {PLANTED_FIELD: (52, 48), SOWN_FIELD: (66, 70)},
        )
        self._sync(crop, entry, pull_fields=[SOWN_FIELD])
        self.assertEqual(self._durations(crop), (52, 70))
        self.assertEqual(self._differences(crop, entry), {PLANTED_FIELD: (52, 48)})

    def test_an_update_to_a_second_duration_is_offered(self) -> None:
        crop, entry = self._linked(BOTH, crop=(52, None), entry=(52, None))
        self._library_edit(entry, **{SOWN_FIELD: 66})

        self.assertTrue(self._has_update(crop))
        response = self.client.post(
            f'{PUBLIC_CROPS_URL}{entry.pk}/import/', {'mode': 'update'}, format='json',
        )

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(self._durations(crop), (52, 66))

    def test_a_second_duration_of_the_project_is_shared_or_kept(self) -> None:
        crop, entry = self._linked(BOTH, crop=(52, None), entry=(52, None))
        self._patch(crop, **{SOWN_FIELD: 66})

        self.assertEqual(self._differences(crop, entry), {SOWN_FIELD: (66, None)})
        self.assertFalse(self._has_update(crop))

        self._library_edit(entry, **{PLANTED_FIELD: 48})
        preview = self.client.get(f'{CROPS_URL}{crop.pk}/public-update/').data
        self.assertEqual([row['field'] for row in preview['changes']], [PLANTED_FIELD])
        response = self.client.post(
            f'{PUBLIC_CROPS_URL}{entry.pk}/import/', {'mode': 'update'}, format='json',
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(self._durations(crop), (48, 66))

        self._sync(crop, entry, push_fields=[SOWN_FIELD])
        entry.refresh_from_db()
        self.assertEqual(self._durations(entry), (48, 66))
        self.assertEqual(self._differences(crop, entry), {})

    def test_an_update_that_changes_the_type_brings_the_new_types_duration(self) -> None:
        crop, entry = self._linked(TRANSPLANTED, crop=(52, None), entry=(52, None))
        self._library_edit(entry, **SOWN, **{PLANTED_FIELD: None, SOWN_FIELD: 66})

        self._sync(crop, entry, pull_fields=[
            'cultivation_types', 'cultivation_type', PLANTED_FIELD, SOWN_FIELD,
        ])

        self.assertEqual(self._durations(crop), (None, 66))
        self.assertEqual(self._differences(crop, entry), {})

    def test_another_default_type_is_no_duration_difference(self) -> None:
        crop, entry = self._linked(BOTH, crop_types=SOWN_FIRST, crop=(52, 66), entry=(52, 66))

        self.assertEqual(set(self._differences(crop, entry)), {'cultivation_type'})

    def test_an_old_client_decides_about_the_default_types_duration(self) -> None:
        cases = ((BOTH, (48, 66), (52, 70)), (SOWN_FIRST, (52, 70), (48, 66)))
        for types, pulled, pushed in cases:
            with self.subTest(default=types['cultivation_type']):
                PublicCrop.objects.update(status=PublicCrop.STATUS_WITHDRAWN)
                Crop.objects.filter(name='Mangold').delete()
                crop, entry = self._linked(types, crop=(52, 66), entry=(48, 70))

                self._sync(crop, entry, pull_fields=['growth_duration_days'])
                self.assertEqual(self._durations(crop), pulled)

                self._patch(crop, **{PLANTED_FIELD: 52, SOWN_FIELD: 66})
                self._sync(crop, entry, push_fields=['growth_duration_days'])
                self.assertEqual(self._durations(entry), pushed)

    def test_an_old_client_pins_edits_and_links_with_the_old_name(self) -> None:
        crop, entry = self._linked(SOWN_FIRST, crop=(52, 66), entry=(52, 66))
        self._patch(crop, growth_duration_days=70, library_pinned_fields=['growth_duration_days'])
        crop.refresh_from_db()
        self.assertEqual(crop.library_pinned_fields, [SOWN_FIELD])
        self.assertEqual(self._differences(crop, entry), {})

        grant_public_library_moderator_access(self.user)
        response = self.client.patch(
            f'{PUBLIC_CROPS_URL}{entry.pk}/',
            {'base_version': entry.version, 'growth_duration_days': 72}, format='json',
        )
        self.assertEqual(response.status_code, 200, response.data)
        entry.refresh_from_db()
        self.assertEqual(self._durations(entry), (52, 72))
        self.assertEqual(response.data['growth_duration_days'], 72)

        Crop.objects.filter(pk=crop.pk).delete()
        unlinked = self._crop('Chard', **SOWN_FIRST, **{SOWN_FIELD: 50})
        response = self.client.post(f'{CROPS_URL}{unlinked.pk}/link-public-crop/', {
            'public_crop_id': entry.pk, 'pull_fields': ['growth_duration_days'],
        }, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(self._durations(unlinked), (None, 72))

    def _publish(self, crop: Crop) -> Any:
        return self.client.post(f'{CROPS_URL}{crop.pk}/publish-public/', {
            'crop_species_id': self.species.pk, 'original_language_code': 'de',
            'publish_as_general': True, 'accepted_public_library_terms': True,
        }, format='json')

    def test_publishing_shares_both(self) -> None:
        crop = self._crop(
            'Chard', crop_species=self.species, harvest_duration_days=30,
            **SOWN_FIRST, **{PLANTED_FIELD: 52, SOWN_FIELD: 66},
        )

        self.assertIn(self._publish(crop).status_code, (200, 201))

        entry = PublicCrop.objects.get(crop_species=self.species)
        self.assertEqual(self._durations(entry), (52, 66))
        self.assertEqual(self._differences(crop, entry), {})

    def test_publishing_requires_only_the_default_types_duration(self) -> None:
        crop = self._crop(
            'Chard', crop_species=self.species, harvest_duration_days=30,
            **SOWN_FIRST, **{PLANTED_FIELD: 52},
        )

        self.assertEqual(self._publish(crop).status_code, 400)
        self.assertEqual(
            [gap.field for gap in get_public_required_field_gaps(crop, require_variety=False)],
            ['growth_duration_days'],
        )

        self._patch(crop, **{PLANTED_FIELD: None, SOWN_FIELD: 66})
        self.assertIn(self._publish(crop).status_code, (200, 201))
        entry = PublicCrop.objects.get(crop_species=self.species)
        self.assertEqual(self._durations(entry), (None, 66))

    def test_a_proposal_carries_both_as_groups_of_their_own(self) -> None:
        entry = self._entry(BOTH, 52, 66)
        proposed = {PLANTED_FIELD: 48, SOWN_FIELD: 70}
        proposal = PublicCropChangeProposal.objects.create(
            public_crop=entry, kind=PublicCropChangeProposal.KIND_EDIT, proposed_by=self.user,
            proposed_data=proposed, **edit_proposal_base(entry, proposed),
        )
        grant_public_library_moderator_access(self.user)

        approve_change_proposal(
            public_crop=entry, proposal_id=proposal.pk, user=self.user,
            expected_version=entry.version,
            expected_proposal_updated_at=proposal.updated_at.isoformat(),
            group_decisions=[
                {'group': PLANTED_FIELD, 'decision': 'reject', 'note': ''},
                {'group': SOWN_FIELD, 'decision': 'accept', 'note': ''},
            ],
        )

        entry.refresh_from_db()
        self.assertEqual(self._durations(entry), (52, 70))

    def test_a_review_names_the_types_whose_duration_the_entry_shows(self) -> None:
        general = self._entry(TRANSPLANTED, 52, None)
        variety = PublicCrop.objects.create(
            name='Mangold', variety='Rhubarb', status=PublicCrop.STATUS_PUBLISHED,
            crop_species=self.species, created_by=self.user,
        )

        def types(entry: PublicCrop, proposed: dict[str, Any]) -> list[str]:
            proposal = PublicCropChangeProposal(
                public_crop=entry, kind=PublicCropChangeProposal.KIND_EDIT, proposed_by=self.user,
                proposed_data=proposed, **edit_proposal_base(entry, proposed),
            )
            proposal.save()
            return review_change_proposal(proposal).as_dict()['growth_duration_types']

        self.assertEqual(types(general, {PLANTED_FIELD: 48}), ['pre_cultivation'])
        self.assertEqual(types(variety, {PLANTED_FIELD: 48}), ['pre_cultivation'])
        self.assertEqual(
            types(general, {**BOTH, SOWN_FIELD: 70}), ['pre_cultivation', 'direct_sowing'],
        )
