"""Prepare a private local Graphic task-selection fixture."""

from datetime import date, timedelta

from django.contrib.auth import get_user_model
from django.core.management.base import CommandError, CommandParser
from django.db import transaction

from farm.history.project_restore import ensure_project_checkpoint
from farm.management.commands.seed_graphical_layout_acceptance import Command as GraphicFixture
from farm.models import PlantingPlan, Project, ProjectMembership, Task

MARKER = 'Synthetic Graphic task details acceptance fixture.'


class Command(GraphicFixture):
    help = 'Preview or create a private garden with tasks on plants, placed layouts and beds.'

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument('--username', required=True)
        parser.add_argument('--database-name', required=True)
        parser.add_argument('--apply', action='store_true')

    def handle(self, *args: object, **options: object) -> None:
        engine, host, name = self.validate_database(str(options['database_name']))
        user = get_user_model().objects.filter(username=options['username'], is_active=True).first()
        if user is None:
            raise CommandError('An existing active local user is required.')
        self.stdout.write(f'Target: {engine}, host={host or "local file"}, database={name}.')
        if not options['apply']:
            self.stdout.write('Preview only: stems and layouts with dated and undated tasks.')
            return

        with transaction.atomic():
            project, created = Project.objects.get_or_create(
                slug=f'local-graphic-task-details-{user.pk}',
                defaults={'name': 'Graphic task details', 'description': MARKER},
            )
            if created:
                ProjectMembership.objects.create(project=project, user=user, role='admin')
                self._populate_selection(project)
                self._add_tasks(project)
                ensure_project_checkpoint(project, user_name=user.username)
            elif project.description != MARKER or not ProjectMembership.objects.filter(
                project=project, user=user, role='admin',
            ).exists():
                raise CommandError('Fixture slug belongs to another project; nothing changed.')
        self.stdout.write(f'Open project {project.pk} in Growing areas → Graphic → Crops & tasks.')

    @staticmethod
    def _add_tasks(project: Project) -> None:
        plans = PlantingPlan.objects.filter(project=project)
        stem = plans.get(individual_bed=True)
        layout = plans.filter(bed__name='Layouts').earliest('pk')
        today = date.today()
        for plan, title, offset in [
            (stem, 'Water the individual plants', 0),
            (stem, 'Inspect the outer leaves', 1),
            (layout, 'Check the drip line', -1),
            (layout, 'Thin the carrots along the entire length of the row', 3),
            (layout, 'Start harvesting', 36),
            (layout, 'Replace the plant labels', None),
        ]:
            Task.objects.create(
                project=project, season=plan.season, planting_plan=plan, title=title,
                due_date=today + timedelta(days=offset) if offset is not None else None,
            )
