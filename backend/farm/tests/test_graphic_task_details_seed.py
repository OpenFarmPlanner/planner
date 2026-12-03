from io import StringIO
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection
from django.test import TestCase, override_settings

from farm.models import Project, Task


@override_settings(DJANGO_ENV='development')
class GraphicTaskDetailsSeedTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user(username='graphic-task-owner')
        self.options = dict(
            username=self.user.username, database_name=str(connection.settings_dict['NAME']),
            stdout=StringIO(),
        )
        self.slug = f'local-graphic-task-details-{self.user.pk}'

    def seed(self, **options):
        call_command('seed_graphic_task_details_acceptance', **{**self.options, **options})

    @patch.dict('os.environ', {'OFP_LOCAL_TEST_DATA': '1'})
    def test_preview_and_repeat_preserve_task_edits(self):
        self.seed()
        self.assertFalse(Project.objects.filter(slug=self.slug).exists())
        self.seed(apply=True)
        tasks = Task.objects.filter(project__slug=self.slug, origin='manual')
        self.assertEqual(tasks.filter(planting_plan__individual_bed=True).count(), 2)
        self.assertEqual(tasks.filter(planting_plan__bed__name='Layouts').count(), 4)
        self.assertEqual(tasks.filter(due_date=None).count(), 1)
        task = tasks.get(title='Water the individual plants')
        task.status = 'completed'
        task.save()
        self.seed(apply=True)
        task.refresh_from_db()
        self.assertEqual(task.status, 'completed')
        self.assertEqual(tasks.count(), 6)

    def test_guards_and_slug_collision(self):
        with patch.dict('os.environ', {'OFP_LOCAL_TEST_DATA': ''}), self.assertRaises(CommandError):
            self.seed(apply=True)
        with patch.dict('os.environ', {'OFP_LOCAL_TEST_DATA': '1'}):
            with self.assertRaises(CommandError):
                self.seed(apply=True, database_name='incorrect')
            Project.objects.create(slug=self.slug, name='Unrelated')
            with self.assertRaises(CommandError):
                self.seed(apply=True)
        self.assertFalse(Task.objects.filter(project__slug=self.slug).exists())
