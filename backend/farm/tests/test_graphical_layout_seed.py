from io import StringIO
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection
from django.test import TestCase, override_settings

from farm.models import Bed, Crop, Field, FieldLayout, PlantingPlan, Project, Task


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
        bed = Bed.objects.get(project__slug=f'local-automatic-bed-layouts-{self.user.pk}')
        plans = PlantingPlan.objects.filter(bed=bed).order_by('pk')
        self.assertEqual([float(p.area_usage_sqm) for p in plans], [6, 3, 3])
        self.assertTrue(all(not p.layout and p.harvest_date for p in plans))
        plans.update(notes='Reviewed locally')
        self.seed(automatic_bed_layouts=True, apply=True)
        self.assertEqual(plans.filter(notes='Reviewed locally').count(), 3)
