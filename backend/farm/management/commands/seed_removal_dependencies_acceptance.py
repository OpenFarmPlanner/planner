"""Prepare private fixtures for opening checked area-removal dependencies."""

from datetime import date

from django.contrib.auth import get_user_model
from django.core.management.base import CommandError, CommandParser
from django.db import transaction
from django.utils import timezone

from farm.history.project_restore import ensure_project_checkpoint
from farm.management.commands.seed_library_import_acceptance import Command as LocalFixtureCommand
from farm.models import (
    Bed,
    Crop,
    Field,
    Location,
    PlantingPlan,
    Project,
    ProjectMembership,
    Season,
    Task,
)
from farm.services.growing_area_geometry import geometry_creation_season

MARKER = 'Synthetic checked area-removal dependency acceptance fixture.'


class Command(LocalFixtureCommand):
    help = 'Prepare a private project for testing removal links and scoped plan deletion.'

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument('--username', required=True)
        parser.add_argument('--database-name', required=True)
        parser.add_argument('--apply', action='store_true')

    def handle(self, *args: object, **options: object) -> None:
        engine, host, database = self.validate_database(str(options['database_name']))
        user = get_user_model().objects.filter(username=options['username'], is_active=True).first()
        if user is None:
            raise CommandError('An existing active local user is required.')
        self.stdout.write(f'Target: {engine}, host={host or "local file"}, database={database}.')
        if not options['apply']:
            self.stdout.write(
                'Preview only: one private project with a recorded plan and task, '
                'two same-name later-season plans, and an unused bed.'
            )
            return
        with transaction.atomic():
            project, created = Project.objects.get_or_create(
                slug=f'ofp-local-removal-dependencies-{user.pk}',
                defaults={'name': 'Entfernungsabhängigkeiten testen', 'description': MARKER},
            )
            if created:
                ProjectMembership.objects.create(project=project, user=user, role='admin')
                self._populate(project, timezone.localdate().year)
                ensure_project_checkpoint(project, user_name=user.username)
            elif project.description != MARKER or not ProjectMembership.objects.filter(
                project=project, user=user, role='admin',
            ).exists():
                raise CommandError('Fixture slug has different ownership; nothing changed.')
        self.stdout.write(f'Open project {project.pk}: {project.name}.')

    @staticmethod
    def _populate(project: Project, year: int) -> None:
        current, future, _ = [Season.objects.create(
            project=project, start_date=date(y, 1, 1), end_date=date(y, 12, 31),
        ) for y in range(year, year + 3)]
        with geometry_creation_season(current):
            location = Location.objects.create(
                project=project, name='Testgärtnerei', length_m=24, width_m=14,
            )
            field = Field.objects.create(
                project=project, location=location, name='Nord', length_m=20, width_m=10,
            )
            recorded_bed, future_bed, _ = [Bed.objects.create(
                project=project, field=field, name=name, length_m=10, width_m=1,
            ) for name in ('Beet mit erfasster Arbeit', 'Beet mit späterer Planung', 'Freies Beet')]
        crop = Crop.objects.create(
            project=project, name='Salat', life_cycle='annual', growth_duration_days=20,
            harvest_duration_days=7, cultivation_type='direct_sowing',
            cultivation_types=['direct_sowing'],
        )
        recorded = PlantingPlan.objects.create(
            project=project, crop=crop, bed=recorded_bed, season=current,
            planting_date=current.start_date, actual_sowing_date=current.start_date,
            cultivation_type='direct_sowing', area_usage_sqm=2,
        )
        Task.objects.create(
            project=project, season=current, planting_plan=recorded, title='Beet vorbereiten',
            description='Erfasste Arbeit am ersten Beet', due_date=current.start_date,
            status='completed',
        )
        for month in (3, 5):
            PlantingPlan.objects.create(
                project=project, crop=crop, bed=future_bed, season=future,
                planting_date=date(year + 1, month, 1), cultivation_type='direct_sowing',
                area_usage_sqm=2,
            )
