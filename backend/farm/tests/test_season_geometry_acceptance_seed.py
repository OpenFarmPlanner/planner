from datetime import date
from io import StringIO
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection
from django.test import TestCase

from farm.models import Field, GrowingAreaGeometryVersion, HarvestAllocation, PlantingPlan, Project


class SeasonGeometryAcceptanceSeedTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user(username='season-geometry-fixture-owner')
        self.output = StringIO()
        self.options = {
            'username': self.user.username,
            'database_name': str(connection.settings_dict['NAME']),
            'stdout': self.output,
        }

    def seed(self, **options):
        call_command('seed_season_geometry_acceptance', **{**self.options, **options})

    @patch.dict('os.environ', {'OFP_LOCAL_TEST_DATA': '1'})
    def test_preview_and_repeat_leave_existing_work_intact(self):
        self.seed()
        self.assertIn('Preview only', self.output.getvalue())
        slug = f'local-season-geometry-{self.user.pk}'
        self.assertFalse(Project.objects.filter(slug=slug).exists())
        self.seed(apply=True)
        project = Project.objects.get(slug=slug)
        self.assertEqual(project.seasons.count(), 4)
        self.assertEqual(project.beds.count(), 10)
        self.assertTrue(project.memberships.filter(user=self.user, role='admin').exists())
        late = project.beds.get(name='Spät erfasstes Beet')
        version = GrowingAreaGeometryVersion.objects.get(bed=late)
        self.assertEqual(version.origin, GrowingAreaGeometryVersion.ORIGIN_LEGACY_OBSERVATION)
        self.assertEqual(version.effective_from, date.today().replace(month=11, day=6))
        self.assertEqual(HarvestAllocation.objects.filter(project=project).count(), 1)
        harvested = project.beds.get(name='Beet mit Frühlingsernte')
        self.assertEqual(harvested.planting_plans.count(), 3)
        self.assertEqual(set(project.tasks.filter(planting_plan__bed=harvested)
                             .values_list('status', flat=True)), {'pending', 'completed'})
        parcel = Field.objects.get(project=project, name='Wurzelgemüse')
        self.assertEqual((parcel.length_m, parcel.width_m), (45, 6))
        plans = PlantingPlan.objects.filter(project=project, bed__field=parcel, area_usage_sqm=8)
        self.assertEqual(plans.count(), 4)
        late.name = 'Edited locally'
        late.save()
        self.seed(apply=True)
        late.refresh_from_db()
        self.assertEqual(late.name, 'Edited locally')
        self.assertEqual(project.beds.count(), 10)

    def test_requires_an_explicit_local_target_and_never_adopts_an_existing_project(self):
        with patch.dict('os.environ', {'OFP_LOCAL_TEST_DATA': ''}), self.assertRaises(CommandError):
            self.seed(apply=True)
        slug = f'local-season-geometry-{self.user.pk}'
        existing = Project.objects.create(name='Existing project', slug=slug)
        with patch.dict('os.environ', {'OFP_LOCAL_TEST_DATA': '1'}):
            with self.assertRaises(CommandError):
                self.seed(apply=True, database_name='other-db')
            with self.assertRaises(CommandError):
                self.seed(apply=True)
        self.assertFalse(existing.beds.exists())
