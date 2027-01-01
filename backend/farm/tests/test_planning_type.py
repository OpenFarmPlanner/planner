"""Planning type: library recommendation, crop default and stored plan type (#2395)."""

from datetime import date
from decimal import Decimal

from crops.models import CropSpecies
from farm.history.restore import _with_legacy_snapshot_fields
from farm.models import (
    Crop,
    HarvestRecord,
    PlantingPlan,
    PublicCrop,
    PublicCropRevision,
    Season,
)
from farm.services.planning_type import (
    PERENNIAL,
    SINGLE_CYCLE,
    legacy_planning_type,
    published_recommendation,
    resolve_crop_planning_type,
    resolve_recommended_planning_type,
)
from farm.services.public_crops import public_crop_revision_values
from farm.tests.api_base import ProjectApiTestCase

PLANS = '/openfarmplanner/api/planting-plans/'
CROPS = '/openfarmplanner/api/crops/'
PUBLIC = '/openfarmplanner/api/public-crops/'


class PlanningTypeServiceTest(ProjectApiTestCase):
    def test_legacy_mapping_never_infers_beyond_a_perennial_life_cycle(self) -> None:
        self.assertEqual(legacy_planning_type('perennial'), PERENNIAL)
        self.assertEqual(legacy_planning_type('annual'), SINGLE_CYCLE)
        self.assertEqual(legacy_planning_type('biennial'), SINGLE_CYCLE)
        self.assertEqual(legacy_planning_type(''), '')
        self.assertEqual(legacy_planning_type(None), '')

    def test_crop_default_is_inherited_by_varieties_and_falls_back_to_single_cycle(self) -> None:
        species = CropSpecies.objects.create(name='Planning type chives')
        general = Crop.objects.create(
            project=self.project, name='Chives', crop_species=species, planning_type=PERENNIAL,
            standing_time_years=5,
        )
        variety = Crop.objects.create(
            project=self.project, name='Chives', variety='Fine leaf', crop_species=species,
        )
        self.assertEqual(resolve_crop_planning_type(variety), PERENNIAL)
        # Botany never decides: a perennial life cycle without a type plans one cycle.
        botanical = Crop.objects.create(
            project=self.project, name='Pepper', life_cycle='perennial',
        )
        self.assertEqual(resolve_crop_planning_type(botanical), SINGLE_CYCLE)
        self.assertEqual(resolve_crop_planning_type(None), SINGLE_CYCLE)
        general.planning_type = SINGLE_CYCLE
        general.save()
        self.assertEqual(resolve_crop_planning_type(Crop.objects.get(pk=variety.pk)), SINGLE_CYCLE)

    def test_library_recommendation_inherits_and_new_entries_publish_only_a_choice(self) -> None:
        species = CropSpecies.objects.create(name='Planning type asparagus')
        general = PublicCrop.objects.create(
            name='Asparagus', crop_species=species, status='published',
            recommended_planning_type=PERENNIAL,
        )
        variety = PublicCrop.objects.create(
            name='Asparagus', variety='Purple', crop_species=species, status='published',
        )
        self.assertEqual(resolve_recommended_planning_type(variety), PERENNIAL)
        lone = PublicCrop.objects.create(name='Pepper', status='published', life_cycle='perennial')
        self.assertEqual(resolve_recommended_planning_type(lone), SINGLE_CYCLE)

        chosen = Crop(project=self.project, name='Asparagus', planning_type=PERENNIAL)
        self.assertEqual(published_recommendation(chosen, None), PERENNIAL)
        fallback = Crop(project=self.project, name='Bean')
        self.assertEqual(published_recommendation(fallback, None), '')
        same_as_general = Crop(
            project=self.project, name='Asparagus', variety='Green', planning_type=PERENNIAL,
        )
        self.assertEqual(published_recommendation(same_as_general, general), '')

    def test_old_snapshots_get_the_missing_planning_type(self) -> None:
        crop = Crop.objects.create(project=self.project, name='Rhubarb', planning_type=PERENNIAL)
        legacy_crop = _with_legacy_snapshot_fields(Crop, {'life_cycle': 'perennial'})
        self.assertEqual(legacy_crop['planning_type'], PERENNIAL)
        annual_crop = _with_legacy_snapshot_fields(Crop, {'life_cycle': 'biennial'})
        self.assertEqual(annual_crop['planning_type'], SINGLE_CYCLE)
        plan = _with_legacy_snapshot_fields(PlantingPlan, {'crop_id': crop.pk})
        self.assertEqual(plan['planning_type'], PERENNIAL)
        current = _with_legacy_snapshot_fields(PlantingPlan, {
            'crop_id': crop.pk, 'planning_type': SINGLE_CYCLE,
        })
        self.assertEqual(current['planning_type'], SINGLE_CYCLE)

    def test_old_library_revisions_derive_the_recommendation(self) -> None:
        entry = PublicCrop.objects.create(name='Revision rhubarb', status='published')

        def restored(snapshot: dict) -> str:
            revision = PublicCropRevision(public_crop=entry, version=1, snapshot=snapshot)
            return public_crop_revision_values(entry, revision)['recommended_planning_type']

        self.assertEqual(restored({'life_cycle': 'perennial'}), PERENNIAL)
        self.assertEqual(restored({'life_cycle': 'annual'}), SINGLE_CYCLE)
        self.assertEqual(restored({}), '')
        self.assertEqual(restored({
            'life_cycle': 'perennial', 'recommended_planning_type': SINGLE_CYCLE,
        }), SINGLE_CYCLE)


class CropPlanningTypeApiTest(ProjectApiTestCase):
    def test_explicit_type_wins_and_life_cycle_only_writes_are_translated(self) -> None:
        # The botanical biennial value is a normal choice again.
        biennial = self.client.post(CROPS, {'name': 'Parsley', 'life_cycle': 'biennial'})
        self.assertEqual(biennial.status_code, 201, biennial.data)
        self.assertEqual(biennial.data['life_cycle'], 'biennial')
        self.assertEqual(biennial.data['planning_type'], SINGLE_CYCLE)

        legacy = self.client.post(CROPS, {
            'name': 'Rhubarb', 'life_cycle': 'perennial', 'standing_time_years': 8,
        })
        self.assertEqual(legacy.status_code, 201, legacy.data)
        self.assertEqual(legacy.data['planning_type'], PERENNIAL)

        explicit = self.client.post(CROPS, {
            'name': 'Pepper', 'life_cycle': 'perennial', 'planning_type': SINGLE_CYCLE,
        })
        self.assertEqual(explicit.status_code, 201, explicit.data)
        self.assertEqual(explicit.data['planning_type'], SINGLE_CYCLE)
        self.assertEqual(explicit.data['effective_planning_type'], SINGLE_CYCLE)

        blank = self.client.post(CROPS, {'name': 'Bean'})
        self.assertEqual(blank.data['planning_type'], '')
        self.assertEqual(blank.data['effective_planning_type'], SINGLE_CYCLE)

    def test_crop_import_keeps_legacy_life_cycle_files_working(self) -> None:
        response = self.client.post(f'{CROPS}import/apply/', {'items': [
            {'name': 'Imported rhubarb', 'life_cycle': 'perennial', 'standing_time_years': 6},
            {'name': 'Imported pepper', 'life_cycle': 'perennial', 'planning_type': 'single_cycle'},
            {'name': 'Imported chives', 'planning_type': 'perennial', 'standing_time_years': 4},
        ]}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['errors'], [])
        stored = dict(Crop.objects.filter(name__startswith='Imported').values_list(
            'name', 'planning_type',
        ))
        self.assertEqual(stored, {
            'Imported rhubarb': PERENNIAL,
            'Imported pepper': SINGLE_CYCLE,
            'Imported chives': PERENNIAL,
        })

    def test_a_perennial_default_needs_a_lifespan(self) -> None:
        missing = self.client.post(CROPS, {'name': 'Chives', 'planning_type': PERENNIAL})
        self.assertEqual(missing.status_code, 400, missing.data)
        self.assertIn('standing_time_years', missing.data)

    def test_variety_reports_the_inherited_default(self) -> None:
        species = CropSpecies.objects.create(name='Planning type rhubarb')
        Crop.objects.create(
            project=self.project, name='Rhubarb', crop_species=species,
            planning_type=PERENNIAL, standing_time_years=8,
        )
        variety = self.client.post(CROPS, {
            'name': 'Rhubarb', 'variety': 'Holsteiner Blut', 'crop_species': species.pk,
        })
        self.assertEqual(variety.status_code, 201, variety.data)
        self.assertEqual(variety.data['planning_type'], '')
        self.assertEqual(variety.data['effective_planning_type'], PERENNIAL)


class PlanPlanningTypeApiTest(ProjectApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.season = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.other_season = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season.pk)
        self.chives = Crop.objects.create(
            project=self.project, name='Chives', life_cycle='perennial',
            planning_type=PERENNIAL, standing_time_years=4, growth_duration_days=60,
            harvest_duration_days=30,
        )

    def plant(self, **data):
        return self.client.post(PLANS, {
            'crop': self.chives.pk, 'bed': self.bed.pk, 'planting_date': '2026-04-01',
            'area_usage_sqm': 2, **data,
        }, format='json')

    def test_new_plan_starts_with_the_crop_default_and_keeps_it(self) -> None:
        created = self.plant()
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data['planning_type'], PERENNIAL)
        self.assertEqual(created.data['crop_planning_type'], PERENNIAL)
        self.assertEqual(created.data['clearing_date'], '2030-04-01')

        changed = self.client.patch(
            f'{CROPS}{self.chives.pk}/', {'planning_type': SINGLE_CYCLE}, format='json',
        )
        self.assertEqual(changed.status_code, 200, changed.data)
        plan = PlantingPlan.objects.get(pk=created.data['id'])
        self.assertEqual(plan.planning_type, PERENNIAL)
        self.assertEqual(plan.clearing_date, date(2030, 4, 1))
        later = self.plant(area_usage_sqm=1)
        self.assertEqual(later.data['planning_type'], SINGLE_CYCLE)

    def test_a_plan_can_be_single_cycle_for_a_perennial_crop(self) -> None:
        created = self.plant(planning_type=SINGLE_CYCLE)
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data['planning_type'], SINGLE_CYCLE)
        self.assertIsNone(created.data['clearing_date'])
        self.assertIsNone(created.data['seasonal_harvest'])
        self.assertIsNone(created.data['crop_standing_time_years'])
        self.assertEqual(created.data['crop_life_cycle'], '')

    def test_switching_the_type_keeps_the_explicit_removal_date(self) -> None:
        plan_id = self.plant(planning_type=SINGLE_CYCLE).data['id']
        url = f'{PLANS}{plan_id}/'
        perennial = self.client.patch(url, {'planning_type': PERENNIAL}, format='json')
        self.assertEqual(perennial.status_code, 200, perennial.data)
        self.assertEqual(perennial.data['clearing_date'], '2030-04-01')

        single = self.client.patch(url, {'planning_type': SINGLE_CYCLE}, format='json')
        self.assertEqual(single.status_code, 200, single.data)
        self.assertEqual(single.data['planning_type'], SINGLE_CYCLE)
        # The removal date belongs to the plan and still bounds its occupancy, as before #2395.
        self.assertEqual(single.data['clearing_date'], '2030-04-01')
        self.assertEqual(single.data['bed_layout_period']['occupied_end'], '2030-04-01')
        self.assertIsNone(single.data['seasonal_harvest'])
        remaining = self.client.get(f'{PLANS}remaining-area/', {
            'bed_id': self.bed.pk, 'start_date': '2027-06-01', 'end_date': '2027-07-01',
        })
        self.assertEqual(remaining.status_code, 200, remaining.data)
        self.assertEqual(Decimal(str(remaining.data['remaining_area_sqm'])), Decimal('18'))

        back = self.client.patch(url, {'planning_type': PERENNIAL}, format='json')
        self.assertEqual(back.status_code, 200, back.data)
        self.assertEqual(back.data['clearing_date'], '2030-04-01')

    def test_a_single_cycle_plan_keeps_a_custom_removal_date_on_switches(self) -> None:
        plan_id = self.plant(clearing_date='2028-10-15').data['id']
        url = f'{PLANS}{plan_id}/'
        single = self.client.patch(url, {'planning_type': SINGLE_CYCLE}, format='json')
        self.assertEqual(single.status_code, 200, single.data)
        self.assertEqual(single.data['clearing_date'], '2028-10-15')
        back = self.client.patch(url, {'planning_type': PERENNIAL}, format='json')
        self.assertEqual(back.data['clearing_date'], '2028-10-15')

    def test_the_type_change_respects_recorded_harvests(self) -> None:
        plan_id = self.plant().data['id']
        PlantingPlan.objects.filter(pk=plan_id).update(actual_harvest_start_date=date(2026, 6, 1))
        rejected = self.client.patch(
            f'{PLANS}{plan_id}/', {'planning_type': SINGLE_CYCLE}, format='json',
        )
        self.assertEqual(rejected.status_code, 400, rejected.data)
        codes = [error['code'] for error in rejected.json()['field_errors']['planning_type']]
        self.assertEqual(codes, ['planning_type_change_recorded_harvest'])
        self.assertEqual(PlantingPlan.objects.get(pk=plan_id).planning_type, PERENNIAL)

    def test_the_type_changes_only_in_the_plans_own_season(self) -> None:
        plan_id = self.plant().data['id']
        rejected = self.client.patch(
            f'{PLANS}{plan_id}/', {'planning_type': SINGLE_CYCLE}, format='json',
            HTTP_X_SEASON_ID=str(self.other_season.pk),
        )
        # Writes are scoped to the selected season; the serializer guard backs this up.
        self.assertEqual(rejected.status_code, 404, rejected.data)
        self.assertEqual(PlantingPlan.objects.get(pk=plan_id).planning_type, PERENNIAL)

    def test_a_crop_change_takes_the_new_crops_default(self) -> None:
        plan_id = self.plant(planning_type=PERENNIAL).data['id']
        moved = self.client.patch(f'{PLANS}{plan_id}/', {'crop': self.crop.pk}, format='json')
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(moved.data['planning_type'], SINGLE_CYCLE)
        self.assertIsNone(moved.data['clearing_date'])

    def test_orm_and_bulk_creation_initialize_from_the_crop(self) -> None:
        plan = PlantingPlan.objects.create(
            project=self.project, crop=self.chives, bed=self.bed, season=self.season,
            planting_date=date(2026, 4, 1),
        )
        self.assertEqual(plan.planning_type, PERENNIAL)
        explicit = PlantingPlan.objects.create(
            project=self.project, crop=self.chives, bed=self.bed, season=self.season,
            planting_date=date(2026, 4, 1), planning_type=SINGLE_CYCLE,
        )
        self.assertEqual(explicit.planning_type, SINGLE_CYCLE)
        bulk, = PlantingPlan.objects.bulk_create([PlantingPlan(
            project=self.project, crop=self.chives, bed=self.bed, season=self.season,
            planting_date=date(2026, 5, 1),
        )])
        self.assertEqual(PlantingPlan.objects.get(pk=bulk.pk).planning_type, PERENNIAL)

    def test_recorded_harvests_with_allocations_block_the_change(self) -> None:
        plan_id = self.plant().data['id']
        harvest = HarvestRecord.objects.create(
            project=self.project, crop=self.chives, date=date(2026, 6, 2), quantity=1,
        )
        harvest.allocations.create(project=self.project, planting_plan_id=plan_id, quantity=1)
        rejected = self.client.patch(
            f'{PLANS}{plan_id}/', {'planning_type': SINGLE_CYCLE}, format='json',
        )
        self.assertEqual(rejected.status_code, 400, rejected.data)


class LibraryPlanningTypeImportTest(ProjectApiTestCase):
    def import_entry(self, entry: PublicCrop) -> Crop:
        response = self.client.post(
            f'{PUBLIC}{entry.pk}/import/', {'base_version': entry.version}, format='json',
        )
        self.assertEqual(response.status_code, 201, response.data)
        return Crop.objects.get(pk=response.data['crop']['id'])

    def test_import_prefills_the_recommendation_and_sync_never_overwrites_it(self) -> None:
        pepper = PublicCrop.objects.create(
            name='Library pepper', status='published', life_cycle='perennial',
        )
        self.assertEqual(self.import_entry(pepper).planning_type, SINGLE_CYCLE)

        chives = PublicCrop.objects.create(
            name='Library chives', status='published', life_cycle='perennial',
            recommended_planning_type=PERENNIAL, standing_time_years=5,
        )
        imported = self.import_entry(chives)
        self.assertEqual(imported.planning_type, PERENNIAL)

        imported.planning_type = SINGLE_CYCLE
        imported.save()
        PublicCrop.objects.filter(pk=chives.pk).update(
            version=2, recommended_planning_type=PERENNIAL, growth_duration_pre_cultivation_days=40,
        )
        pulled = self.client.post(f'{CROPS}{imported.pk}/public-sync/', {
            'public_crop_id': chives.pk, 'pull_fields': ['growth_duration_days'],
            'push_fields': [], 'base_version': 2,
        }, format='json')
        self.assertEqual(pulled.status_code, 200, pulled.data)
        imported.refresh_from_db()
        self.assertEqual(imported.growth_duration_days, 40)
        self.assertEqual(imported.planning_type, SINGLE_CYCLE)

    def test_a_variety_inherits_its_general_entrys_recommendation(self) -> None:
        species = CropSpecies.objects.create(name='Library asparagus')
        general = PublicCrop.objects.create(
            name='Asparagus', crop_species=species, status='published',
            recommended_planning_type=PERENNIAL, standing_time_years=10,
        )
        variety = PublicCrop.objects.create(
            name='Asparagus', variety='Purple', crop_species=species, status='published',
        )
        kultur = self.import_entry(general)
        self.assertEqual(kultur.planning_type, PERENNIAL)
        sorte = self.import_entry(variety)
        # Stored blank: the Sorte inherits the same default from its Kultur.
        self.assertEqual(sorte.planning_type, '')
        self.assertEqual(resolve_crop_planning_type(sorte), PERENNIAL)
