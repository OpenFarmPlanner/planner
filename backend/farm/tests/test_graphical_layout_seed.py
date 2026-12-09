from io import StringIO
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection
from django.test import TestCase, override_settings

from farm.models import Bed, Crop, Field, FieldLayout, PlantingPlan, Project, Task
from farm.services.bed_capacity import SuccessionRule, bed_occupancy_period, calculate_bed_capacity


@override_settings(DJANGO_ENV='development')
class GraphicalLayoutSeedTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user(username='graphical-fixture-owner')
        self.options = dict(username=self.user.username,
                            database_name=str(connection.settings_dict['NAME']), stdout=StringIO())
        self.environment = patch.dict('os.environ', {'OFP_LOCAL_TEST_DATA': '1'})
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def seed(self, **options):
        call_command('seed_graphical_layout_acceptance', **{**self.options, **options})

    def test_preview_then_apply_and_repeat_preserve_manual_edits(self):
        before = Project.objects.count()
        self.seed()
        self.assertEqual(Project.objects.count(), before)
        self.assertIn('Preview only', self.options['stdout'].getvalue())
        self.seed(apply=True)
        project = Project.objects.get(slug=f'local-graphical-layout-{self.user.pk}')
        self.assertEqual(Field.objects.filter(project=project).count(), 3)
        self.assertEqual(Bed.objects.filter(project=project).count(), 3)
        self.assertFalse(FieldLayout.objects.filter(project=project).exists())
        bed = Bed.objects.filter(project=project).first()
        bed.name = 'Manual acceptance edit'
        bed.save()
        self.seed(apply=True)
        bed.refresh_from_db()
        self.assertEqual(bed.name, 'Manual acceptance edit')
        self.assertEqual(Project.objects.count(), before + 1)

    def test_opt_in_target_confirmation_and_active_user_are_required(self):
        before = Project.objects.count()
        for options in [dict(database_name='wrong'), dict(username='missing')]:
            with self.assertRaises(CommandError):
                self.seed(apply=True, **options)
        with patch.dict('os.environ', {'OFP_LOCAL_TEST_DATA': ''}), self.assertRaises(CommandError):
            self.seed(apply=True)
        with patch.dict(connection.settings_dict, {
            'ENGINE': 'django.db.backends.postgresql', 'HOST': 'remote.example',
        }), self.assertRaises(CommandError):
            self.seed(apply=True)
        self.assertEqual(Project.objects.count(), before)

    def test_slug_collision_does_not_claim_or_modify_existing_project(self):
        project = Project.objects.create(
            slug=f'local-graphical-layout-{self.user.pk}', name='Existing',
        )
        with self.assertRaises(CommandError):
            self.seed(apply=True)
        project.refresh_from_db()
        self.assertEqual(project.name, 'Existing')
        self.assertFalse(Field.objects.filter(project=project).exists())


    def test_selection_fixture_uses_its_own_project_and_keeps_moved_plans(self):
        before = Project.objects.count()
        self.seed(include_multiselection=True)
        self.assertEqual(Project.objects.count(), before)
        self.seed(include_multiselection=True, apply=True)
        project = Project.objects.get(slug=f'local-graphic-selection-{self.user.pk}')
        plans = PlantingPlan.objects.filter(project=project)
        self.assertEqual(plans.exclude(layout={}).count(), 3)
        self.assertEqual(len(plans.get(individual_bed=True).individual_positions), 2)
        plan = plans.filter(bed__name='Layouts').first()
        plan.layout['x_m'] = 1.25
        plan.save()
        self.seed(include_multiselection=True, apply=True)
        plan.refresh_from_db()
        self.assertEqual(plan.layout['x_m'], 1.25)
        self.assertEqual(Project.objects.count(), before + 1)

    def test_move_fixture_is_isolated_and_retains_record_links_on_repeat(self):
        before = Project.objects.count()
        self.seed(include_plant_moves=True)
        self.assertEqual(Project.objects.count(), before)
        self.seed(include_plant_moves=True, apply=True)
        project = Project.objects.get(name='Graphic plant moves')
        record = project.harvest_records.get()
        plan = record.allocations.get().planting_plan
        self.assertEqual((plan.individual_total, len(plan.individual_positions)), (3, 2))
        self.assertFalse(plan.tasks.exists())
        dated = PlantingPlan.objects.get(project=project, actual_transplanting_date__isnull=False)
        self.assertFalse(dated.tasks.exists() or dated.crop_losses.exists())
        task = Task.objects.get(project=project, origin='manual')
        self.assertEqual(task.planting_plan.crop.name, 'Orchard cherry')
        self.assertTrue(task.planting_plan.crop_losses.filter(extent_unit='plants').exists())
        self.assertEqual(
            sorted(project.crop_losses.values_list('extent_unit', flat=True)),
            ['percent', 'plants'],
        )
        task.title = 'Revised task'
        task.save()
        self.seed(include_plant_moves=True, apply=True)
        self.assertEqual(project.harvest_records.get().pk, record.pk)
        task.refresh_from_db()
        self.assertEqual(task.title, 'Revised task')


    def test_mobile_editors_fixture_preserves_stored_canopy_and_pending_stems(self):
        before = Project.objects.count()
        self.seed(planting_editors=True)
        self.assertEqual(Project.objects.count(), before)
        self.seed(planting_editors=True, apply=True)
        project = Project.objects.get(slug=f'local-graphic-planting-editors-{self.user.pk}')
        plans = PlantingPlan.objects.filter(project=project)
        self.assertTrue(plans.filter(layout__kind='rows').exists())
        self.assertTrue(plans.filter(layout__kind='area').exists())
        apple = plans.get(crop__variety='Topaz')
        self.assertEqual(float(apple.estimated_canopy_diameter_m), 3.8)
        self.assertEqual(apple.individual_count, 2)
        self.assertEqual(len(apple.individual_positions), 1)
        beetroot = Crop.objects.get(project=project, name='Beetroot')
        self.assertIsNone(beetroot.estimated_canopy_diameter_m)
        plans.filter(pk=apple.pk).update(notes='Local acceptance note')
        self.seed(planting_editors=True, apply=True)
        apple.refresh_from_db()
        self.assertEqual(apple.notes, 'Local acceptance note')

    def test_automatic_bed_fixture_keeps_existing_plans(self):
        before = Project.objects.count()
        self.seed(automatic_bed_layouts=True)
        self.assertEqual(Project.objects.count(), before)
        self.seed(automatic_bed_layouts=True, apply=True)
        bed = Bed.objects.get(project__slug=f'local-automatic-bed-layouts-{self.user.pk}',
                              name='Strip bed')
        plans = PlantingPlan.objects.filter(bed=bed).order_by('pk')
        self.assertEqual([float(p.area_usage_sqm) for p in plans], [6, 3, 3])
        self.assertTrue(all(not p.layout and p.harvest_date for p in plans))
        plans.update(notes='Reviewed locally')
        self.seed(automatic_bed_layouts=True, apply=True)
        self.assertEqual(plans.filter(notes='Reviewed locally').count(), 3)

    def test_automatic_bed_fixture_capacity_cases_follow_the_backend_rules(self):
        """#2313: overfull, succession, fragmented and incomplete data, per the save check."""
        self.seed(automatic_bed_layouts=True, apply=True)
        project = Project.objects.get(slug=f'local-automatic-bed-layouts-{self.user.pk}')
        rule = SuccessionRule.for_project(project)

        def fits(plan: PlantingPlan) -> bool:
            start, firm_end, _ = bed_occupancy_period(plan, rule)
            capacity = calculate_bed_capacity(plan.bed, start=start, end=firm_end,
                                              exclude_plan_id=plan.pk, rule=rule)
            return capacity.has_room_for(plan.area_usage_sqm)

        def plans(bed_name: str) -> list[PlantingPlan]:
            return list(PlantingPlan.objects.filter(bed__project=project, bed__name=bed_name)
                        .select_related('bed', 'crop').order_by('planting_date', 'pk'))

        self.assertFalse(all(fits(plan) for plan in plans('Overfull bed')))
        predecessor, follow_up = plans('Succession bed')
        self.assertTrue(fits(predecessor) and fits(follow_up))
        _, firm_end, occupied_end = bed_occupancy_period(predecessor, rule)
        self.assertLess(firm_end, follow_up.planting_date)
        self.assertGreaterEqual(occupied_end, follow_up.planting_date)
        fixed, automatic = sorted(plans('Fragmented bed'), key=lambda plan: not plan.layout)
        self.assertTrue(fits(fixed) and fits(automatic))
        self.assertEqual(fixed.layout['y_m'], 2)
        self.assertGreater(float(automatic.area_usage_sqm) / 1.2, 2)
        [incomplete] = plans('Incomplete data bed')
        self.assertIsNone(bed_occupancy_period(incomplete, rule))
        self.assertTrue(all(fits(plan) for plan in plans('Strip bed')))

    def test_kept_automatic_bed_project_gains_missing_capacity_beds_only(self):
        self.seed(automatic_bed_layouts=True, apply=True)
        project = Project.objects.get(slug=f'local-automatic-bed-layouts-{self.user.pk}')
        PlantingPlan.objects.filter(project=project, bed__name='Succession bed').delete()
        Bed.objects.filter(project=project, name='Succession bed').delete()
        PlantingPlan.objects.filter(project=project).update(notes='Reviewed locally')
        before = set(PlantingPlan.objects.filter(project=project).values_list('pk', flat=True))
        self.seed(automatic_bed_layouts=True, apply=True)
        self.assertIn('Added capacity beds: Succession bed.', self.options['stdout'].getvalue())
        after = PlantingPlan.objects.filter(project=project)
        self.assertEqual(after.filter(notes='Reviewed locally').count(), len(before))
        added = after.exclude(pk__in=before).values_list('crop__name', flat=True)
        self.assertEqual(sorted(added), ['Early lettuce', 'Kale'])
        self.seed(automatic_bed_layouts=True, apply=True)
        self.assertIn('Capacity beds already exist.', self.options['stdout'].getvalue())
        self.assertEqual(Bed.objects.filter(project=project).count(), 5)

    def test_automatic_bed_fixture_puts_the_capacity_beds_in_a_parcel_of_their_own(self):
        """#2397: the strip bed and the four capacity beds do not share the Graphic parcel."""
        self.seed(automatic_bed_layouts=True, apply=True)
        project = Project.objects.get(slug=f'local-automatic-bed-layouts-{self.user.pk}')
        beds = {bed.name: bed
                for bed in Bed.objects.filter(project=project).select_related('field')}
        self.assertEqual(beds['Strip bed'].field.name, 'Vegetables')
        capacity = {'Overfull bed', 'Succession bed', 'Fragmented bed', 'Incomplete data bed'}
        self.assertEqual({beds[name].field.name for name in capacity}, {'Capacity beds'})
        parcel = beds['Overfull bed'].field
        self.assertEqual(parcel.location_id, beds['Strip bed'].field.location_id)
        self.assertEqual((parcel.width_m, parcel.length_m), (10, 6))
        self.assertGreaterEqual(parcel.width_m, sum(beds[name].width_m for name in capacity))

    def test_kept_project_without_capacity_beds_gets_them_in_a_new_parcel(self):
        self.seed(automatic_bed_layouts=True, apply=True)
        project = Project.objects.get(slug=f'local-automatic-bed-layouts-{self.user.pk}')
        PlantingPlan.objects.filter(project=project).exclude(bed__name='Strip bed').delete()
        Bed.objects.filter(project=project).exclude(name='Strip bed').delete()
        Field.objects.filter(project=project, name='Capacity beds').delete()
        strip = Bed.objects.get(project=project, name='Strip bed')
        kept = list(PlantingPlan.objects.filter(bed=strip).values_list('pk', 'area_usage_sqm'))
        self.seed(automatic_bed_layouts=True, apply=True)
        self.assertIn('Added capacity beds: Overfull bed, Succession bed, Fragmented bed, '
                      'Incomplete data bed.', self.options['stdout'].getvalue())
        self.assertEqual(list(Bed.objects.filter(field=strip.field).values_list('name', flat=True)),
                         ['Strip bed'])
        self.assertEqual(
            Bed.objects.filter(project=project, field__name='Capacity beds').count(), 4)
        self.assertEqual(
            list(PlantingPlan.objects.filter(bed=strip).values_list('pk', 'area_usage_sqm')), kept)
