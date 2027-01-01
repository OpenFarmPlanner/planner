from datetime import date
from decimal import Decimal

from farm.history.project_restore import capture_project_state, record_project_checkpoint
from farm.models import (
    Bed,
    Crop,
    Field,
    GrowingAreaGeometryVersion,
    Location,
    PlantingPlan,
    Project,
    Season,
)
from farm.services.plant_count import compute_plan_plant_count
from farm.tests.api_base import ProjectApiTestCase

GROUPS_URL = '/openfarmplanner/api/parcel-rotation-groups/'
SEASONS_URL = '/openfarmplanner/api/seasons/'


class ParcelRotationApiTest(ProjectApiTestCase):
    def setUp(self):
        super().setUp()
        self.rotation_fields = []
        self.rotation_beds = []
        for name, area in (('North', '10.0'), ('South', '8.1'), ('West', '7.3')):
            field = Field.objects.create(project=self.project, location=self.location, name=name)
            self.rotation_fields.append(field)
            self.rotation_beds.append(
                [
                    Bed.objects.create(
                        project=self.project, field=field, name=bed_name, area_sqm=Decimal(area)
                    )
                    for bed_name in ('Lower', 'Upper')
                ]
            )

    def _configuration(self):
        return {
            'name': 'Market garden',
            'parcels': [
                {'id': field.pk, 'bed_ids': [bed.pk for bed in reversed(beds)]}
                for field, beds in zip(self.rotation_fields, self.rotation_beds, strict=True)
            ],
        }

    def _create_group(self):
        created = self.client.post(GROUPS_URL, self._configuration(), format='json')
        self.assertEqual(created.status_code, 201, created.data)
        return created.data

    def _season(self, year):
        return Season.objects.create(
            project=self.project,
            start_date=date(year, 1, 1),
            end_date=date(year, 12, 31),
        )

    def _plan(self, season, bed, area, *, notes='', quantity=None):
        return PlantingPlan.objects.create(
            project=self.project,
            crop=self.crop,
            bed=bed,
            season=season,
            notes=notes,
            planting_date=date(season.start_date.year, 4, 1),
            cultivation_type='direct_sowing',
            area_usage_sqm=Decimal(area),
            quantity=quantity,
        )

    def test_group_order_is_persisted_and_membership_is_project_scoped(self):
        group = self._create_group()
        group_url = f'{GROUPS_URL}{group["id"]}/'
        configuration = self._configuration()
        configuration['parcels'].reverse()
        changed = self.client.put(group_url, configuration, format='json')
        self.assertEqual(changed.status_code, 200, changed.data)
        first = self.client.get(GROUPS_URL).data[0]['parcels'][0]
        self.assertEqual(first['id'], self.rotation_fields[-1].pk)
        self.assertEqual(
            [bed['id'] for bed in first['beds']],
            [bed.pk for bed in reversed(self.rotation_beds[-1])],
        )
        duplicate = self.client.post(
            GROUPS_URL,
            {**configuration, 'name': 'Another group'},
            format='json',
        )
        self.assertEqual(duplicate.status_code, 400, duplicate.data)

        foreign_project = Project.objects.create(name='Other farm', slug='other-rotation-farm')
        foreign_location = Location.objects.create(project=foreign_project, name='Other site')
        foreign_field = Field.objects.create(
            project=foreign_project,
            location=foreign_location,
            name='Other parcel',
        )
        foreign = self.client.put(
            group_url,
            {
                'name': 'Foreign configuration',
                'parcels': [{'id': foreign_field.pk}],
            },
            format='json',
        )
        self.assertEqual(foreign.status_code, 400, foreign.data)
        self.assertEqual(len(self.client.get(GROUPS_URL).data), 1)
        self.assertEqual(self.client.delete(group_url).status_code, 204)
        self.assertEqual(self.client.get(GROUPS_URL).data, [])

    def test_three_steps_restore_exact_areas_and_preserve_quantity_override(self):
        self._assert_three_steps_restore_areas('3.33', '3.33', '3.34')

    def test_three_steps_restore_exact_areas_measured_in_feet(self):
        square_foot = Decimal('0.09290304')
        for beds, square_feet in zip(self.rotation_beds, (250, 300, 175), strict=True):
            for bed in beds:
                bed.area_sqm = square_feet * square_foot
                bed.save()
        self._assert_three_steps_restore_areas(
            *(str(area * square_foot) for area in (83, 83, 84)),
        )

    def _assert_three_steps_restore_areas(self, *areas: str) -> None:
        self._create_group()
        source = self._season(2026)
        originals = [
            self._plan(source, self.rotation_beds[0][0], area, notes=area, quantity=25)
            for area in areas
        ]
        for dest_index, year in zip((1, 2, 0), (2027, 2028, 2029), strict=True):
            target = self._season(year)
            record_project_checkpoint(self.project, capture_project_state(self.project))
            api = f'{SEASONS_URL}{target.pk}/'
            preview = self.client.get(
                f'{api}copy-preview/',
                {
                    'source_season_id': source.pk,
                    'rotate_parcels': True,
                },
            )
            self.assertEqual(preview.status_code, 200, preview.data)
            rotation = preview.data['parcel_rotation']
            self.assertTrue(rotation['enabled'], rotation)
            self.assertEqual(len(rotation['mappings']), 3)
            self.assertEqual(len(rotation['moves']), 3)
            response = self.client.post(
                f'{api}copy-from/',
                {
                    'source_season_id': source.pk,
                    'rotate_parcels': True,
                    'parcel_rotation_fingerprint': rotation['fingerprint'],
                },
                format='json',
            )
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response.data['copied_count'], 3)
            target_bed = self.rotation_beds[dest_index][0]
            copies = list(PlantingPlan.objects.filter(season=target).order_by('pk'))
            self.assertEqual({plan.bed_id for plan in copies}, {target_bed.pk})
            self.assertEqual(sum(plan.area_usage_sqm for plan in copies), target_bed.area_sqm)
            self.assertEqual({plan.quantity for plan in copies}, {25})
            source = target
        self.assertEqual(
            sorted(plan.area_usage_sqm for plan in copies),
            sorted(plan.area_usage_sqm for plan in originals),
        )
        self.assertEqual(PlantingPlan.objects.filter(season=originals[0].season).count(), 3)

    def test_adding_bed_keeps_rotation_available_but_invalidates_stale_fingerprint(self):
        group = self._create_group()
        source = self._season(2026)
        self._plan(source, self.rotation_beds[0][0], '5.00')
        params = {'copy_target': 'adopt', 'source_season_id': source.pk, 'rotate_parcels': True}
        preview = self.client.get(f'{SEASONS_URL}creation-options/', params)
        self.assertEqual(preview.status_code, 200, preview.data)
        rotation = preview.data['parcel_rotation']['adopt']
        self.assertTrue(rotation['enabled'], rotation)

        field = self.rotation_fields[0]
        Bed.objects.create(project=self.project, field=field, name='New bed')
        refreshed = self.client.get(f'{SEASONS_URL}creation-options/', params)
        self.assertTrue(refreshed.data['parcel_rotation']['adopt']['available'])
        self.assertEqual(refreshed.data['parcel_rotation']['adopt']['issues'], [])
        self.assertNotEqual(
            refreshed.data['parcel_rotation']['adopt']['fingerprint'],
            rotation['fingerprint'],
        )
        rejected = self.client.post(
            f'{SEASONS_URL}create-and-copy/',
            {
                **preview.data['due_period'],
                'source_season_id': source.pk,
                'rotate_parcels': True,
                'parcel_rotation_fingerprint': rotation['fingerprint'],
            },
            format='json',
        )
        self.assertEqual(rejected.status_code, 409, rejected.data)
        self.assertEqual(rejected.data['code'], 'parcel_rotation_preview_changed')
        self.assertEqual(Season.objects.filter(project=self.project).count(), 1)
        self.assertEqual(PlantingPlan.objects.filter(project=self.project).count(), 1)
        # Deprecated `valid` field stays True now that unequal bed counts are allowed.
        self.assertTrue(self.client.get(f'{GROUPS_URL}{group["id"]}/').data['valid'])

    def test_nonconsecutive_source_copies_without_rotating(self):
        self._create_group()
        source = self._season(2025)
        target = self._season(2027)
        original = self._plan(source, self.rotation_beds[0][0], '4')
        record_project_checkpoint(self.project, capture_project_state(self.project))
        api = f'{SEASONS_URL}{target.pk}/'
        preview = self.client.get(
            f'{api}copy-preview/',
            {
                'source_season_id': source.pk,
                'rotate_parcels': True,
            },
        )
        self.assertFalse(preview.data['parcel_rotation']['available'])
        result = self.client.post(
            f'{api}copy-from/', {'source_season_id': source.pk}, format='json'
        )
        self.assertEqual(result.status_code, 200, result.data)
        copied = PlantingPlan.objects.get(season=target)
        self.assertEqual(copied.bed_id, original.bed_id)
        self.assertEqual(copied.area_usage_sqm, original.area_usage_sqm)

    def test_rotated_bought_in_plants_have_no_seed_demand(self):
        self._create_group()
        source, target = self._season(2026), self._season(2027)
        self.crop.seed_rate_value = 2
        self.crop.seed_rate_unit = 'g_per_m2'
        self.crop.save()
        original = self._plan(source, self.rotation_beds[0][0], '4', quantity=25)
        PlantingPlan.objects.filter(pk=original.pk).update(
            cultivation_type=PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT,
        )
        preview = self.client.get(
            f'{SEASONS_URL}{target.pk}/copy-preview/',
            {
                'source_season_id': source.pk,
                'rotate_parcels': True,
            },
        )
        self.assertEqual(preview.status_code, 200, preview.data)
        move = preview.data['parcel_rotation']['moves'][0]
        self.assertEqual(move['quantity_override'], 25)
        self.assertIsNone(move['seed_requirement'])
        self.assertIsNone(move['seed_unit'])

    def test_undated_draft_scales_without_reserving_bed_capacity(self):
        self._create_group()
        source, target = self._season(2026), self._season(2027)
        draft = self._plan(source, self.rotation_beds[0][0], '5')
        PlantingPlan.objects.filter(pk=draft.pk).update(planting_date=None)
        winter = self._plan(source, self.rotation_beds[1][0], '8.1')
        PlantingPlan.objects.filter(pk=winter.pk).update(
            planting_date=date(2026, 10, 15),
            harvest_date=date(2027, 5, 1),
            harvest_end_date=date(2027, 6, 1),
        )
        record_project_checkpoint(self.project, capture_project_state(self.project))
        path = f'{SEASONS_URL}{target.pk}/'
        params = {'source_season_id': source.pk, 'rotate_parcels': True}
        preview = self.client.get(f'{path}copy-preview/', params)
        rotation = preview.data['parcel_rotation']
        self.assertTrue(rotation['enabled'], rotation)
        self.assertEqual(rotation['continuing_count'], 1)
        self.assertEqual(rotation['moves'][0]['new_area_sqm'], Decimal('4.05'))
        copied = self.client.post(
            f'{path}copy-from/',
            {
                **params,
                'parcel_rotation_fingerprint': rotation['fingerprint'],
            },
            format='json',
        )
        self.assertEqual(copied.status_code, 200, copied.data)
        copy = target.planting_plans.get()
        self.assertEqual(copy.bed_id, winter.bed_id)
        self.assertEqual(copy.area_usage_sqm, Decimal('4.05'))
        self.assertIsNone(copy.planting_date)

    def test_changed_crop_family_finding_requires_a_fresh_confirmation(self):
        self._create_group()
        previous, source, target = [self._season(year) for year in (2025, 2026, 2027)]
        self.crop.crop_family_id = 'Brassicaceae'
        self.crop.rotation_break_years = 4
        self.crop.save()
        self._plan(source, self.rotation_beds[0][0], '5')
        prior = self._plan(previous, self.rotation_beds[1][0], '3')
        replacement = Crop.objects.create(
            project=self.project,
            name='Replacement cabbage',
            crop_family_id='Brassicaceae',
            rotation_break_years=4,
        )
        path = f'{SEASONS_URL}{target.pk}/'
        params = {'source_season_id': source.pk, 'rotate_parcels': True}
        old = self.client.get(f'{path}copy-preview/', params, HTTP_ACCEPT_LANGUAGE='fr').data
        PlantingPlan.objects.filter(pk=prior.pk).update(crop=replacement)
        record_project_checkpoint(self.project, capture_project_state(self.project))
        new = self.client.get(f'{path}copy-preview/', params, HTTP_ACCEPT_LANGUAGE='fr').data
        self.assertEqual((old['conflict_count'], new['conflict_count']), (1, 1))
        self.assertNotEqual(old['items'][0]['findings'], new['items'][0]['findings'])
        stale = self.client.post(
            f'{path}copy-from/',
            {
                **params,
                'parcel_rotation_fingerprint': old['parcel_rotation']['fingerprint'],
            },
            format='json',
            HTTP_ACCEPT_LANGUAGE='fr',
        )
        self.assertEqual(stale.status_code, 409, stale.data)
        self.assertFalse(target.planting_plans.exists())
        confirmed = self.client.post(
            f'{path}copy-from/',
            {
                **params,
                'parcel_rotation_fingerprint': new['parcel_rotation']['fingerprint'],
            },
            format='json',
            HTTP_ACCEPT_LANGUAGE='fr',
        )
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        self.assertEqual(target.planting_plans.count(), 1)

    def test_partial_coverage_and_date_basis_match_guided_copy(self):
        self._create_group()
        source = self._season(2026)
        first = self._plan(source, self.rotation_beds[0][0], '2', notes='First crop')
        self._plan(source, self.rotation_beds[0][0], '3', notes='Second crop')
        PlantingPlan.objects.filter(pk=first.pk).update(actual_sowing_date=date(2026, 4, 8))
        record_project_checkpoint(self.project, capture_project_state(self.project))
        params = {'copy_target': 'adopt', 'source_season_id': source.pk, 'rotate_parcels': True}
        planned = self.client.get(f'{SEASONS_URL}creation-options/', params)
        actual = self.client.get(
            f'{SEASONS_URL}creation-options/', {**params, 'use_actual_dates': True}
        )
        old = planned.data['parcel_rotation']['adopt']
        new = actual.data['parcel_rotation']['adopt']
        self.assertEqual(old['moves'][0]['planting_date'], date(2027, 4, 1))
        self.assertEqual(new['moves'][0]['planting_date'], date(2027, 4, 8))
        self.assertNotEqual(old['fingerprint'], new['fingerprint'])
        payload = {
            **actual.data['due_period'],
            'source_season_id': source.pk,
            'rotate_parcels': True,
            'use_actual_dates': True,
        }
        stale = self.client.post(
            f'{SEASONS_URL}create-and-copy/',
            {
                **payload,
                'parcel_rotation_fingerprint': old['fingerprint'],
            },
            format='json',
        )
        self.assertEqual(stale.status_code, 409, stale.data)
        confirmed = self.client.post(
            f'{SEASONS_URL}create-and-copy/',
            {
                **payload,
                'parcel_rotation_fingerprint': new['fingerprint'],
            },
            format='json',
        )
        self.assertEqual(confirmed.status_code, 201, confirmed.data)
        copies = PlantingPlan.objects.filter(season_id=confirmed.data['id']).order_by('pk')
        self.assertEqual(
            list(copies.values_list('bed_id', flat=True)), [self.rotation_beds[1][0].pk] * 2
        )
        self.assertEqual(
            list(copies.values_list('area_usage_sqm', flat=True)),
            [Decimal('1.62'), Decimal('2.43')],
        )
        self.assertEqual(copies.first().planting_date, date(2027, 4, 8))

    def test_continuing_plan_keeps_its_bed_and_blocks_insufficient_rotated_capacity(self):
        rotation = self._create_group()
        source = self._season(2026)
        target = self._season(2027)
        candidate = self._plan(source, self.rotation_beds[0][0], '9', notes='Spring')
        winter = self._plan(source, self.rotation_beds[1][0], '4', notes='Winter')
        PlantingPlan.objects.filter(pk=winter.pk).update(
            planting_date=date(2026, 10, 15),
            harvest_date=date(2027, 6, 15),
            harvest_end_date=date(2027, 7, 15),
        )
        previous = PlantingPlan.objects.values().get(pk=winter.pk)
        record_project_checkpoint(self.project, capture_project_state(self.project))
        path = f'{SEASONS_URL}{target.pk}/'
        params = {'source_season_id': source.pk}
        rotated = self.client.get(f'{path}copy-preview/', {**params, 'rotate_parcels': True})
        self.assertEqual(rotated.data['continuing_count'], 1)
        self.assertFalse(rotated.data['parcel_rotation']['available'])
        self.assertEqual(rotated.data['parcel_rotation']['issues'][0]['code'], 'bed_capacity')
        rejected = self.client.post(f'{path}copy-from/', {**params, 'rotate_parcels': True})
        self.assertEqual(rejected.status_code, 409, rejected.data)
        plain = self.client.get(f'{path}copy-preview/', params)
        self.assertTrue(plain.data['parcel_rotation']['available'])
        self.assertFalse(plain.data['parcel_rotation']['enabled'])
        self.assertEqual(plain.data['total'], 1)
        response = self.client.post(f'{path}copy-from/', params)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['continuing_count'], 1)
        self.assertEqual(PlantingPlan.objects.get(season=target).bed_id, candidate.bed_id)
        self.assertEqual(PlantingPlan.objects.values().get(pk=winter.pk), previous)
        self.assertTrue(self.client.get(f'{GROUPS_URL}{rotation["id"]}/').data['valid'])

    def test_conflict_treatment_decides_which_copies_need_rotated_capacity(self):
        """#1573: copies without a bed or skipped take no area on their rotated bed."""
        self._create_group()
        previous, source, target = [self._season(year) for year in (2025, 2026, 2027)]
        self.crop.crop_family_id = 'Brassicaceae'
        self.crop.rotation_break_years = 4
        self.crop.save()
        lettuce = Crop.objects.create(project=self.project, name='Lettuce')
        conflicting = self._plan(source, self.rotation_beds[0][0], '5', notes='Conflict')
        self._plan(previous, self.rotation_beds[1][0], '1')
        fitting = self._plan(source, self.rotation_beds[0][1], '2', notes='Fits')
        outside = self._plan(source, self.bed, '1', notes='Outside the group')
        occupied = self._plan(target, self.rotation_beds[1][0], '7')
        PlantingPlan.objects.filter(pk__in=(occupied.pk, outside.pk)).update(crop=lettuce)
        record_project_checkpoint(self.project, capture_project_state(self.project))
        path = f'{SEASONS_URL}{target.pk}/'
        params = {'source_season_id': source.pk, 'rotate_parcels': True}

        def preview(mode):
            response = self.client.get(
                f'{path}copy-preview/', {**params, 'rotation_conflicts': mode},
            )
            self.assertEqual(response.status_code, 200, response.data)
            return response.data

        keep = preview('keep')
        self.assertFalse(keep['parcel_rotation']['available'])
        self.assertEqual(
            [issue['code'] for issue in keep['parcel_rotation']['issues']], ['bed_capacity'],
        )
        for mode, expected_beds in (
            ('without_bed', {None, self.rotation_beds[1][1].pk, self.bed.pk}),
            ('skip', {self.rotation_beds[1][1].pk, self.bed.pk}),
        ):
            with self.subTest(mode=mode):
                data = preview(mode)
                rotation = data['parcel_rotation']
                self.assertTrue(rotation['enabled'])
                self.assertEqual(rotation['issues'], [])
                self.assertEqual(
                    [move['source_plan_id'] for move in rotation['moves']], [fitting.pk],
                )
                self.assertEqual(rotation['unchanged_count'], 1)
                self.assertEqual(data['conflict_count'], 1)
                self.assertEqual(data['items'][0]['source_plan_id'], conflicting.pk)
                confirmed = self.client.post(
                    f'{path}copy-from/',
                    {
                        **params,
                        'rotation_conflicts': mode,
                        'parcel_rotation_fingerprint': rotation['fingerprint'],
                    },
                    format='json',
                )
                self.assertEqual(confirmed.status_code, 200, confirmed.data)
                copies = target.planting_plans.exclude(pk=occupied.pk)
                self.assertEqual(set(copies.values_list('bed_id', flat=True)), expected_beds)
                copies.delete()

    def test_transition_preview_matches_rotation_in_both_created_seasons(self):
        self._create_group()
        source = Season.objects.create(
            project=self.project,
            start_date=date(2025, 9, 1),
            end_date=date(2026, 8, 31),
        )
        first = self._plan(source, self.rotation_beds[0][0], '4', notes='October')
        second = self._plan(source, self.rotation_beds[0][1], '5', notes='April')
        PlantingPlan.objects.filter(pk=first.pk).update(planting_date=date(2025, 10, 12))
        PlantingPlan.objects.filter(pk=second.pk).update(planting_date=date(2026, 4, 10))
        record_project_checkpoint(self.project, capture_project_state(self.project))
        params = {'source_season_id': source.pk, 'rotate_parcels': True}
        preview = self.client.get(
            f'{SEASONS_URL}creation-options/',
            {
                **params,
                'copy_target': 'transition',
            },
        )
        report = preview.data['parcel_rotation']['transition']
        self.assertTrue(report['enabled'], report)
        response = self.client.post(
            f'{SEASONS_URL}create-transition/',
            {
                **params,
                'copy': True,
                'parcel_rotation_fingerprint': report['fingerprint'],
            },
            format='json',
        )
        self.assertEqual(response.status_code, 201, response.data)
        for season_key, bed, planting_date in (
            ('transition_season', self.rotation_beds[1][0], date(2026, 10, 12)),
            ('followup_season', self.rotation_beds[1][1], date(2027, 4, 10)),
        ):
            copy = PlantingPlan.objects.get(season_id=response.data[season_key]['id'])
            self.assertEqual(copy.bed_id, bed.pk)
            self.assertEqual(copy.planting_date, planting_date)

    def test_rotation_uses_dated_sizes_and_reports_a_retired_target(self):
        from farm.models import GrowingAreaGeometryVersion as Version

        self._create_group()
        this_year = date.today().year
        source = self._season(this_year)
        target = self._season(this_year + 1)
        self._plan(source, self.rotation_beds[0][0], '5')
        south_lower = self.rotation_beds[1][0]
        widened = Version.objects.create(
            project=self.project, bed=south_lower, parent_field=self.rotation_fields[1],
            effective_from=target.start_date, origin=Version.ORIGIN_PHYSICAL_CHANGE,
            confirmed_area_sqm=Decimal('16.2'), measurement_basis=Version.BASIS_DECLARED_AREA,
        )
        url = f'{SEASONS_URL}{target.pk}/copy-preview/'
        params = {'source_season_id': source.pk, 'rotate_parcels': True}
        rotation = self.client.get(url, params).data['parcel_rotation']
        self.assertEqual(rotation['issues'], [])
        # 5 of the source's 10 m² scale to the target's 16.2 m² from its season.
        self.assertEqual(Decimal(str(rotation['moves'][0]['new_area_sqm'])), Decimal('8.1'))

        widened.state = Version.STATE_RETIRED
        widened.origin = Version.ORIGIN_RETIREMENT
        widened.save()
        rotation = self.client.get(url, params).data['parcel_rotation']
        self.assertIn('bed_unavailable', [issue['code'] for issue in rotation['issues']])


class ParcelRotationUnequalAndLayoutsTest(ProjectApiTestCase):
    def _season(self, year):
        return Season.objects.create(
            project=self.project,
            start_date=date(year, 1, 1),
            end_date=date(year, 12, 31),
        )

    def _parcel(self, name, bed_count, *, width=None, length=None, area='10.0'):
        field = Field.objects.create(project=self.project, location=self.location, name=name)
        beds = []
        for idx in range(1, bed_count + 1):
            bed_area = (
                Decimal(str(width * length)).quantize(Decimal('0.1'))
                if width is not None and length is not None
                else Decimal(area)
            )
            beds.append(
                Bed.objects.create(
                    project=self.project,
                    field=field,
                    name=f'{name} {idx}',
                    width_m=width,
                    length_m=length,
                    area_sqm=bed_area,
                )
            )
        return field, beds

    def _group(self, name, parcels):
        payload = {
            'name': name,
            'parcels': [
                {'id': field.pk, 'bed_ids': [bed.pk for bed in beds]}
                for field, beds in parcels
            ],
        }
        res = self.client.post(GROUPS_URL, payload, format='json')
        self.assertEqual(res.status_code, 201, res.data)
        return res.data

    def _plan(self, season, bed, area='4.00', *, layout=None, notes='', row_count=None,
              row_length_m=None, planting_date=None, crop=None):
        return PlantingPlan.objects.create(
            project=self.project,
            crop=crop or self.crop,
            bed=bed,
            season=season,
            notes=notes,
            planting_date=planting_date or date(season.start_date.year, 4, 1),
            cultivation_type='direct_sowing',
            area_usage_sqm=Decimal(area),
            layout=layout or {},
            row_count=row_count,
            row_length_m=Decimal(row_length_m) if row_length_m is not None else None,
        )

    def _copy_with_rotation(self, source, target, *, mode=None):
        record_project_checkpoint(self.project, capture_project_state(self.project))
        params = {'source_season_id': source.pk, 'rotate_parcels': True}
        if mode is not None:
            params['rotation_conflicts'] = mode
        preview = self.client.get(f'{SEASONS_URL}{target.pk}/copy-preview/', params)
        self.assertEqual(preview.status_code, 200, preview.data)
        rotation = preview.data['parcel_rotation']
        self.assertTrue(rotation['enabled'], rotation)
        body = {
            **params,
            'parcel_rotation_fingerprint': rotation['fingerprint'],
        }
        res = self.client.post(f'{SEASONS_URL}{target.pk}/copy-from/', body, format='json')
        self.assertEqual(res.status_code, 200, res.data)
        return preview.data, res.data

    def _dated_dims(self, bed, day, *, width, length):
        from farm.models import GrowingAreaGeometryVersion as Version

        area = Decimal(str(width * length)).quantize(Decimal('0.1'))
        # A bed created on ``day`` already has its first observation then.
        Version.objects.update_or_create(bed=bed, effective_from=day, defaults={
            'project': self.project, 'parent_field': bed.field,
            'origin': Version.ORIGIN_PHYSICAL_CHANGE,
            'width_m': width, 'length_m': length, 'confirmed_area_sqm': area,
            'measurement_basis': Version.BASIS_DIMENSIONS,
        })

    def test_unequal_bed_counts_8_to_6_and_6_to_8_in_one_group(self):
        field_a, beds_a = self._parcel('East', 8, area='10.0')
        field_b, beds_b = self._parcel('West', 6, area='8.0')
        self._group('Mixed', [(field_a, beds_a), (field_b, beds_b)])
        source, target = self._season(2026), self._season(2027)
        for idx, bed in enumerate(beds_a, start=1):
            self._plan(source, bed, area='5.00', notes=f'A{idx}')
        for idx, bed in enumerate(beds_b, start=1):
            self._plan(source, bed, area='4.00', notes=f'B{idx}')

        preview, copied = self._copy_with_rotation(source, target)
        rotation = preview['parcel_rotation']
        self.assertEqual(preview['total'], 14)
        self.assertEqual(copied['copied_count'], 14)
        self.assertEqual(preview['unplaced_layout_count'], 0)
        self.assertEqual(
            {p['source_bed'] for p in rotation['without_bed_plans']},
            {'East 7', 'East 8'},
        )
        self.assertEqual(
            {Decimal(str(p['area_sqm'])) for p in rotation['without_bed_plans']},
            {Decimal('5.00')},
        )
        by_note = {p.notes: p for p in PlantingPlan.objects.filter(season=target)}
        for idx in range(1, 7):
            self.assertEqual(by_note[f'A{idx}'].bed_id, beds_b[idx - 1].pk)
            self.assertEqual(by_note[f'A{idx}'].area_usage_sqm, Decimal('4.00'))
            self.assertEqual(by_note[f'B{idx}'].bed_id, beds_a[idx - 1].pk)
            self.assertEqual(by_note[f'B{idx}'].area_usage_sqm, Decimal('5.00'))
        for idx in (7, 8):
            self.assertIsNone(by_note[f'A{idx}'].bed_id)
            self.assertEqual(by_note[f'A{idx}'].area_usage_sqm, Decimal('5.00'))
            self.assertEqual(by_note[f'A{idx}'].planting_date, date(2027, 4, 1))
        target_bed_ids = set(
            PlantingPlan.objects.filter(season=target).values_list('bed_id', flat=True)
        )
        self.assertNotIn(beds_a[6].pk, target_bed_ids)
        self.assertNotIn(beds_a[7].pk, target_bed_ids)

    def test_unequal_group_with_three_parcels_and_parcel_without_beds(self):
        p1, b1 = self._parcel('P1', 3, area='10.0')
        p2, b2 = self._parcel('P2', 0, area='10.0')
        p3, b3 = self._parcel('P3', 2, area='10.0')
        self._group('Three', [(p1, b1), (p2, b2), (p3, b3)])
        source, target = self._season(2026), self._season(2027)
        for idx, bed in enumerate(b1, start=1):
            self._plan(source, bed, area='3.00', notes=f'P1-{idx}')
        for idx, bed in enumerate(b3, start=1):
            self._plan(source, bed, area='4.00', notes=f'P3-{idx}')

        preview, copied = self._copy_with_rotation(source, target)
        self.assertEqual(copied['copied_count'], 5)
        self.assertEqual(len(preview['parcel_rotation']['without_bed_plans']), 3)
        by_note = {p.notes: p for p in PlantingPlan.objects.filter(season=target)}
        for idx in (1, 2, 3):
            self.assertIsNone(by_note[f'P1-{idx}'].bed_id)
            self.assertEqual(by_note[f'P1-{idx}'].area_usage_sqm, Decimal('3.00'))
        self.assertEqual(by_note['P3-1'].bed_id, b1[0].pk)
        self.assertEqual(by_note['P3-2'].bed_id, b1[1].pk)

    def test_custom_bed_order_decides_excess_beds(self):
        p1, b1 = self._parcel('Alpha', 3, area='10.0')
        p2, b2 = self._parcel('Beta', 2, area='10.0')
        self._group('Ordered', [(p1, [b1[2], b1[1], b1[0]]), (p2, b2)])
        source, target = self._season(2026), self._season(2027)
        for idx, bed in enumerate(b1, start=1):
            self._plan(source, bed, area='2.00', notes=f'B{idx}')

        preview, _ = self._copy_with_rotation(source, target)
        self.assertEqual(
            [p['source_bed'] for p in preview['parcel_rotation']['without_bed_plans']],
            ['Alpha 1'],
        )
        by_note = {p.notes: p for p in PlantingPlan.objects.filter(season=target)}
        self.assertEqual(by_note['B3'].bed_id, b2[0].pk)
        self.assertEqual(by_note['B2'].bed_id, b2[1].pk)
        self.assertIsNone(by_note['B1'].bed_id)

    def test_individual_plants_on_excess_bed_are_skipped_and_previewed(self):
        p1, b1 = self._parcel('Big', 2, width=1.0, length=4.0)
        p2, b2 = self._parcel('Small', 1, width=1.0, length=4.0)
        self._group('Ind', [(p1, b1), (p2, b2)])
        source = self._season(2026)
        self._plan(source, b1[0], area='2.00', notes='Moved')
        self._plan(source, b1[1], area='1.50', notes='NoBed')
        PlantingPlan.objects.create(
            project=self.project, crop=self.crop, bed=b1[1], season=source,
            notes='Individual', planting_date=date(2026, 4, 1),
            individual_bed=True, individual_count=3,
            individual_positions=[{'id': 'p1', 'x_m': 0.5, 'y_m': 1.0}],
        )
        record_project_checkpoint(self.project, capture_project_state(self.project))
        params = {'copy_target': 'adopt', 'source_season_id': source.pk, 'rotate_parcels': True}
        options = self.client.get(f'{SEASONS_URL}creation-options/', params)
        self.assertEqual(options.status_code, 200, options.data)
        rotation = options.data['parcel_rotation']['adopt']
        self.assertEqual(len(rotation['without_bed_plans']), 1)
        self.assertEqual(len(rotation['skipped_individual_plans']), 1)
        self.assertEqual(rotation['skipped_individual_plans'][0]['source_bed'], 'Big 2')
        # Guided preview total excludes the dropped individual bed plan.
        self.assertEqual(options.data['copy_preview']['adopt']['total'], 2)
        self.assertEqual(options.data['copy_preview']['adopt']['copied'], 2)

        created = self.client.post(
            f'{SEASONS_URL}create-and-copy/',
            {
                **options.data['due_period'],
                'source_season_id': source.pk,
                'rotate_parcels': True,
                'parcel_rotation_fingerprint': rotation['fingerprint'],
            },
            format='json',
        )
        self.assertEqual(created.status_code, 201, created.data)
        copies = PlantingPlan.objects.filter(season_id=created.data['id'])
        self.assertEqual(set(copies.values_list('notes', flat=True)), {'Moved', 'NoBed'})

    def test_transition_copy_keeps_followup_plan_when_individual_plan_is_dropped(self):
        p1, b1 = self._parcel('Big', 2, width=1.0, length=4.0)
        p2, b2 = self._parcel('Small', 1, width=1.0, length=4.0)
        self._group('Trans', [(p1, b1), (p2, b2)])
        source = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )
        PlantingPlan.objects.create(
            project=self.project, crop=self.crop, bed=b1[1], season=source,
            notes='DropInTransition', planting_date=date(2025, 10, 5),
            individual_bed=True, individual_count=2,
            individual_positions=[{'id': 'p1', 'x_m': 0.5, 'y_m': 1.0}],
        )
        self._plan(source, b1[0], area='2.00', notes='Followup', planting_date=date(2026, 4, 10))
        record_project_checkpoint(self.project, capture_project_state(self.project))
        params = {'source_season_id': source.pk, 'rotate_parcels': True}
        preview = self.client.get(
            f'{SEASONS_URL}creation-options/', {**params, 'copy_target': 'transition'},
        )
        report = preview.data['parcel_rotation']['transition']
        self.assertEqual(preview.data['copy_preview']['transition']['total'], 1)
        self.assertEqual(preview.data['copy_preview']['transition']['copied'], 0)
        self.assertEqual(preview.data['copy_preview']['transition_followup']['copied'], 1)
        created = self.client.post(
            f'{SEASONS_URL}create-transition/',
            {**params, 'copy': True, 'parcel_rotation_fingerprint': report['fingerprint']},
            format='json',
        )
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(created.data['transition_copied_count'], 0)
        self.assertEqual(created.data['followup_copied_count'], 1)
        followup_plan = PlantingPlan.objects.get(season_id=created.data['followup_season']['id'])
        self.assertEqual((followup_plan.notes, followup_plan.bed_id), ('Followup', b2[0].pk))

    def test_unequal_group_with_all_three_conflict_treatments_no_double_counting(self):
        p1, b1 = self._parcel('Nord', 2, area='10.0')
        p2, b2 = self._parcel('Süd', 1, area='10.0')
        self._group('Conflicts', [(p1, b1), (p2, b2)])
        previous, source, target = (self._season(y) for y in (2025, 2026, 2027))
        self.crop.crop_family_id = 'Brassicaceae'
        self.crop.rotation_break_years = 4
        self.crop.save()
        self._plan(previous, b2[0], area='2.00', notes='Prev')
        self._plan(source, b1[0], area='3.00', notes='Conflict')
        self._plan(source, b1[1], area='4.00', notes='Excess')
        for mode, expected_copied, expected_beds in (
            ('keep', 2, {b2[0].pk, None}),
            ('without_bed', 2, {None}),
            ('skip', 1, {None}),
        ):
            with self.subTest(mode=mode):
                preview, copied = self._copy_with_rotation(source, target, mode=mode)
                self.assertEqual(preview['total'], 2)
                self.assertEqual(preview['conflict_count'], 1)
                self.assertEqual(len(preview['parcel_rotation']['without_bed_plans']), 1)
                self.assertEqual(copied['copied_count'], expected_copied)
                actual_beds = set(
                    PlantingPlan.objects.filter(season=target).values_list('bed_id', flat=True)
                )
                self.assertEqual(actual_beds, expected_beds)
                target.planting_plans.all().delete()

    def test_recreating_a_deleted_season_keeps_the_confirmed_rotation_valid(self):
        # The restored copies occupy the rotated bed; the preview cannot see them (#3350).
        layout = {
            'kind': 'rows', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 1.0, 'length_m': 2.0,
            'direction': 'along_length', 'margin_m': None,
        }
        p1, b1 = self._parcel('A', 1, width=1.0, length=4.0)
        p2, b2 = self._parcel('B', 1, width=1.0, length=4.0)
        self._group('Restore', [(p1, b1), (p2, b2)])
        source = self._season(2026)
        for placed in ({}, layout):
            with self.subTest(layout=bool(placed)):
                PlantingPlan.objects.filter(season=source).delete()
                self._plan(source, b1[0], area='2.00', layout=placed)
                record_project_checkpoint(self.project, capture_project_state(self.project))
                params = {
                    'copy_target': 'adopt', 'source_season_id': source.pk, 'rotate_parcels': True,
                }

                def create(params=params):
                    options = self.client.get(f'{SEASONS_URL}creation-options/', params)
                    return self.client.post(f'{SEASONS_URL}create-and-copy/', {
                        **options.data['due_period'], 'source_season_id': source.pk,
                        'rotate_parcels': True,
                        'parcel_rotation_fingerprint':
                            options.data['parcel_rotation']['adopt']['fingerprint'],
                    }, format='json')

                first = create()
                self.assertEqual(first.status_code, 201, first.data)
                self.client.delete(f"{SEASONS_URL}{first.data['id']}/")

                again = create()

                if placed:
                    self.assertEqual(again.status_code, 409, again.data)
                    self.assertEqual(again.data['code'], 'layout_overlapping_footprint')
                    self.assertFalse(Season.objects.filter(pk=first.data['id']).exists())
                else:
                    self.assertEqual(again.status_code, 201, again.data)
                    self.assertEqual(again.data['planting_plan_count'], 2)
                Season.all_objects.filter(pk=first.data['id']).delete()

    def test_adding_bed_to_one_group_does_not_affect_other_group(self):
        g1a, g1ab = self._parcel('G1A', 1, area='10.0')
        g1b, g1bb = self._parcel('G1B', 2, area='10.0')
        g2a, g2ab = self._parcel('G2A', 1, area='10.0')
        g2b, g2bb = self._parcel('G2B', 1, area='10.0')
        self._group('Group 1', [(g1a, g1ab), (g1b, g1bb)])
        self._group('Group 2', [(g2a, g2ab), (g2b, g2bb)])
        source, target = self._season(2026), self._season(2027)
        self._plan(source, g1bb[1], area='2.00', notes='G1Excess')
        self._plan(source, g2ab[0], area='3.00', notes='G2Move')

        _, copied = self._copy_with_rotation(source, target)
        self.assertEqual(copied['copied_count'], 2)
        by_note = {p.notes: p for p in PlantingPlan.objects.filter(season=target)}
        self.assertIsNone(by_note['G1Excess'].bed_id)
        self.assertEqual(by_note['G2Move'].bed_id, g2bb[0].pk)

    def test_rotated_layout_kept_in_equal_and_larger_beds_without_drift(self):
        layout = {
            'kind': 'rows', 'x_m': 0.0, 'y_m': 0.5, 'width_m': 1.0, 'length_m': 2.0,
            'direction': 'along_length', 'margin_m': None,
        }
        p1, b1 = self._parcel('A', 1, width=1.0, length=4.0)
        p2, b2 = self._parcel('B', 1, width=1.0, length=4.0)
        p3, b3 = self._parcel('C', 1, width=2.0, length=6.0)
        self._group('Layouts', [(p1, b1), (p2, b2), (p3, b3)])
        s26, s27, s28, s29 = (self._season(y) for y in (2026, 2027, 2028, 2029))
        for bed in (b1[0], b2[0]):
            self._dated_dims(bed, s26.start_date, width=1.0, length=4.0)
        self._dated_dims(b3[0], s26.start_date, width=2.0, length=6.0)
        self._plan(
            s26, b1[0], area='2.00', layout=layout, row_count=2, row_length_m='2.0',
        )

        source = s26
        for target, expected_bed in ((s27, b2[0]), (s28, b3[0]), (s29, b1[0])):
            preview, _ = self._copy_with_rotation(source, target)
            self.assertEqual(preview['unplaced_layout_count'], 0)
            move = preview['parcel_rotation']['moves'][0]
            self.assertTrue(move['layout_kept'])
            self.assertEqual(Decimal(str(move['new_area_sqm'])), Decimal('2.00'))
            self.assertEqual(move['old_plant_count'], move['new_plant_count'])
            copy = PlantingPlan.objects.get(season=target)
            self.assertEqual(copy.bed_id, expected_bed.pk)
            self.assertEqual(copy.layout, layout)
            self.assertEqual(copy.area_usage_sqm, Decimal('2.00'))
            self.assertEqual((copy.row_count, copy.row_length_m), (2, Decimal('2.0')))
            source = target

    def test_rotated_layout_dropped_when_smaller_unmeasured_multipart_or_excess(self):
        single = {
            'kind': 'rows', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 1.2, 'length_m': 3.0,
            'direction': 'along_length', 'margin_m': None,
        }
        multipart = {
            'kind': 'rows', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 1.0, 'length_m': 4.5,
            'parts': [
                {'kind': 'rows', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 1.0, 'length_m': 2.0},
                {'kind': 'rows', 'x_m': 0.0, 'y_m': 2.5, 'width_m': 1.0, 'length_m': 2.0},
            ],
        }
        p1, b1 = self._parcel('Src', 5, width=1.2, length=5.0)
        p2, b2 = self._parcel('Dst', 4, area='3.6')
        self._group('Drop', [(p1, b1), (p2, b2)])
        source, target = self._season(2026), self._season(2027)
        # 1: narrower, 2: shorter, 3: unmeasured (no version dimensions), 4: multipart overflows,
        # 5: excess bed (copied without bed, NOT counted in unplaced_layout_count).
        self._dated_dims(b2[0], source.start_date, width=1.0, length=5.0)
        self._dated_dims(b2[1], source.start_date, width=1.2, length=2.5)
        self._dated_dims(b2[3], source.start_date, width=1.2, length=4.0)
        self._plan(source, b1[0], area='3.60', layout=single, notes='narrow')
        self._plan(source, b1[1], area='3.60', layout=single, notes='short')
        self._plan(source, b1[2], area='3.60', layout=single, notes='unmeasured')
        self._plan(source, b1[3], area='4.00', layout=multipart, notes='multi')
        self._plan(source, b1[4], area='3.60', layout=single, notes='excess')

        preview, _ = self._copy_with_rotation(source, target)
        self.assertEqual(preview['unplaced_layout_count'], 4)
        self.assertEqual(preview['parcel_rotation']['unplaced_layout_count'], 4)
        by_note = {p.notes: p for p in PlantingPlan.objects.filter(season=target)}
        for note in ('narrow', 'short', 'unmeasured', 'multi'):
            self.assertEqual(by_note[note].layout, {})
            self.assertIsNotNone(by_note[note].bed_id)
        self.assertIsNone(by_note['excess'].bed_id)
        self.assertEqual(by_note['excess'].layout, {})
        self.assertEqual(by_note['excess'].area_usage_sqm, Decimal('3.60'))

    def test_conflicting_rotated_layouts_do_not_fail_copy(self):
        layout = {
            'kind': 'rows', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 1.0, 'length_m': 2.0,
            'direction': 'along_length', 'margin_m': None,
        }
        p1, b1 = self._parcel('Left', 2, width=1.0, length=6.0)
        p2, b2 = self._parcel('Right', 2, width=1.0, length=6.0)
        self._group('Overlap', [(p1, b1), (p2, b2)])
        source, target = self._season(2026), self._season(2027)
        for bed in (*b1, *b2):
            self._dated_dims(bed, source.start_date, width=1.0, length=6.0)
        # Conflict with existing plan already in target bed 1.
        self._plan(target, b2[0], area='2.00', layout=layout, notes='Existing')
        self._plan(source, b1[0], area='2.00', layout=layout, notes='HitsExisting')
        # Two plans in source bed 2 that would overlap on target bed 2.
        self._plan(source, b1[1], area='2.00', layout=layout, notes='First')
        self._plan(source, b1[1], area='2.00', layout=layout, notes='Second')

        preview, copied = self._copy_with_rotation(source, target)
        self.assertEqual(copied['copied_count'], 3)
        self.assertEqual(preview['unplaced_layout_count'], 2)
        by_note = {p.notes: p for p in PlantingPlan.objects.filter(season=target)}
        self.assertEqual(by_note['HitsExisting'].layout, {})
        self.assertEqual(by_note['First'].layout, layout)
        self.assertEqual(by_note['Second'].layout, {})

    def test_unequal_rotation_preview_query_count_is_constant(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        layout = {
            'kind': 'rows', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 1.0, 'length_m': 2.0,
            'direction': 'along_length', 'margin_m': None,
        }
        p1, b1 = self._parcel('Q1', 3, width=1.0, length=6.0)
        p2, b2 = self._parcel('Q2', 2, width=1.0, length=6.0)
        self._group('QueryGroup', [(p1, b1), (p2, b2)])
        source, target = self._season(2026), self._season(2027)
        for bed in (*b1, *b2):
            self._dated_dims(bed, source.start_date, width=1.0, length=6.0)
        self._plan(source, b1[0], area='2.00', layout=layout)
        self._plan(source, b1[2], area='2.00', layout=layout)

        url = f'{SEASONS_URL}{target.pk}/copy-preview/'
        params = {'source_season_id': source.pk, 'rotate_parcels': True}
        self.client.get(url, params)  # warm up
        with CaptureQueriesContext(connection) as baseline:
            first = self.client.get(url, params)
        self.assertEqual(first.status_code, 200)

        for _ in range(4):
            extra = Bed.objects.create(
                project=self.project, field=p1, name=f'Extra {_}',
                width_m=1.0, length_m=6.0, area_sqm=Decimal('6.0'),
            )
            self._dated_dims(extra, source.start_date, width=1.0, length=6.0)
            self._plan(source, extra, area='2.00', layout=layout)
        self._plan(source, b1[1], area='2.00', layout=layout)
        with CaptureQueriesContext(connection) as after:
            second = self.client.get(url, params)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(len(after), len(baseline))


    def _assert_unplaced(self, preview):
        plans = preview['unplaced_layout_plans']
        self.assertEqual(preview['unplaced_layout_count'], len(plans))
        self.assertEqual(preview['parcel_rotation']['unplaced_layout_count'], len(plans))
        return plans

    def test_unplaced_layout_list_names_beds_and_matches_the_copied_quantities(self):
        layout = {
            'kind': 'rows', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 1.2, 'length_m': 6.0,
            'direction': 'along_length', 'margin_m': None,
        }
        self.crop.distance_within_row_m = Decimal('0.25')
        self.crop.row_spacing_m = Decimal('1.0')
        self.crop.save()
        p1, b1 = self._parcel('Ost', 3, width=1.2, length=6.0)
        p2, b2 = self._parcel('West', 3, area='3.6')
        self._group('Shrink', [(p1, b1), (p2, b2)])
        source, target = self._season(2026), self._season(2027)
        for bed in b1:
            self._dated_dims(bed, source.start_date, width=1.2, length=6.0)
        # Too short, overlapping an existing plan, and without recorded dimensions.
        self._dated_dims(b2[0], target.start_date, width=1.2, length=3.0)
        self._dated_dims(b2[1], target.start_date, width=1.2, length=6.0)
        self._plan(target, b2[1], area='0.10', layout=layout, notes='Existing')
        for index, note in enumerate(('large', 'overlap', 'unmeasured')):
            self._plan(source, b1[index], area='3.60', layout=layout, notes=note)

        preview, _ = self._copy_with_rotation(source, target)

        plans = self._assert_unplaced(preview)
        copies = {
            p.copied_from_plan_id: p
            for p in PlantingPlan.objects.filter(season=target, copied_from_plan_id__isnull=False)
        }
        self.assertEqual(len(plans), 3)
        self.assertEqual(
            [(p['source_bed'], p['target_bed']) for p in plans],
            [('Ost 1', 'West 1'), ('Ost 2', 'West 2'), ('Ost 3', 'West 3')],
        )
        for entry in plans:
            copy = copies[entry['source_plan_id']]
            self.assertEqual(copy.layout, {})
            self.assertEqual(entry['target_bed_id'], copy.bed_id)
            self.assertEqual(Decimal(str(entry['new_area_sqm'])), copy.area_usage_sqm)
            self.assertEqual(entry['new_plant_count'], compute_plan_plant_count(copy).count)
        self.assertEqual(
            (Decimal(str(plans[0]['old_area_sqm'])), Decimal(str(plans[0]['new_area_sqm']))),
            (Decimal('3.60'), Decimal('1.80')),
        )
        self.assertEqual((plans[0]['old_plant_count'], plans[0]['new_plant_count']), (14, 7))
        # The list does not replace the move details.
        self.assertEqual(len(preview['parcel_rotation']['moves']), 3)

    def test_unplaced_layout_list_matches_each_rotation_conflict_treatment(self):
        layout = {
            'kind': 'rows', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 1.0, 'length_m': 6.0,
            'direction': 'along_length', 'margin_m': None,
        }
        p1, b1 = self._parcel('Nord', 3, width=1.0, length=6.0)
        p2, b2 = self._parcel('Süd', 2, width=1.0, length=3.0)
        self._group('Treatments', [(p1, b1), (p2, b2)])
        previous, source, target = (self._season(y) for y in (2025, 2026, 2027))
        self.crop.crop_family_id = 'Brassicaceae'
        self.crop.rotation_break_years = 4
        self.crop.save()
        for bed in b1:
            self._dated_dims(bed, previous.start_date, width=1.0, length=6.0)
        for bed in b2:
            self._dated_dims(bed, previous.start_date, width=1.0, length=3.0)
        self._plan(previous, b2[0], area='1.00', notes='Prev')
        self._plan(source, b1[0], area='6.00', layout=layout, notes='Conflict')
        self._plan(source, b1[1], area='6.00', layout=layout, notes='Fine')
        self._plan(source, b1[2], area='6.00', layout=layout, notes='NoTargetBed')

        for mode, expected in (
            ('keep', [('Nord 1', 'Süd 1'), ('Nord 2', 'Süd 2')]),
            ('without_bed', [('Nord 1', None), ('Nord 2', 'Süd 2')]),
            ('skip', [('Nord 2', 'Süd 2')]),
        ):
            with self.subTest(mode=mode):
                preview, _ = self._copy_with_rotation(source, target, mode=mode)
                plans = self._assert_unplaced(preview)
                self.assertEqual([(p['source_bed'], p['target_bed']) for p in plans], expected)
                target.planting_plans.all().delete()

    def test_guided_creation_lists_unplaced_layouts_with_and_without_rotation(self):
        layout = {
            'kind': 'rows', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 1.0, 'length_m': 6.0,
            'direction': 'along_length', 'margin_m': None,
        }
        p1, b1 = self._parcel('Lang', 1, width=1.0, length=6.0)
        p2, b2 = self._parcel('Kurz', 1, width=1.0, length=3.0)
        self._group('Guided', [(p1, b1), (p2, b2)])
        source = Season.objects.create(
            project=self.project, start_date=date(2025, 9, 1), end_date=date(2026, 8, 31),
        )
        # Recorded before the source season, so the shrink below is the later change.
        GrowingAreaGeometryVersion.objects.filter(bed__in=(b1[0], b2[0])).update(
            effective_from=date(2020, 1, 1),
        )
        # The source bed itself shrinks before the new season, so copying without
        # rotation loses the placement too.
        self._dated_dims(b1[0], date(2026, 9, 1), width=1.0, length=4.0)
        self._plan(source, b1[0], area='6.00', layout=layout, planting_date=date(2026, 4, 1))
        options_url = f'{SEASONS_URL}creation-options/'

        rotated = self.client.get(options_url, {'rotate_parcels': True}).data
        self.assertEqual(
            [(p['source_bed'], p['target_bed']) for p in rotated['unplaced_layout_plans']['adopt']],
            [('Lang 1', 'Kurz 1')],
        )
        self.assertEqual(rotated['parcel_rotation']['adopt']['unplaced_layout_count'], 1)

        same_bed = self.client.get(options_url).data['unplaced_layout_plans']['adopt']
        self.assertEqual(
            [(p['source_bed'], p['target_bed']) for p in same_bed], [('Lang 1', 'Lang 1')],
        )
        self.assertEqual(same_bed[0]['old_area_sqm'], same_bed[0]['new_area_sqm'])
