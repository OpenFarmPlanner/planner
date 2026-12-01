"""Prepare private synthetic plans for checking numeric row suggestions."""

from datetime import date
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.management.base import CommandError, CommandParser
from django.db import transaction

from farm.management.commands.seed_library_import_acceptance import Command as LocalFixtureCommand
from farm.models import Bed, Crop, Field, Location, PlantingPlan, Project, ProjectMembership, Season
from farm.services.growing_area_geometry import geometry_creation_season

MARKER = 'Synthetic numeric row acceptance fixture.'


class Command(LocalFixtureCommand):
    help = 'Preview or create a private project for checking row suggestions in two measured beds.'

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
            self.stdout.write(
                'Preview only: a private project with one partial and one whole-bed carrot plan.'
            )
            return

        with transaction.atomic():
            project, created = Project.objects.get_or_create(
                slug=f'local-numeric-rows-{user.pk}',
                defaults={'name': 'Reihenvorschläge testen', 'description': MARKER},
            )
            if not created:
                if project.description != MARKER or not ProjectMembership.objects.filter(
                    project=project, user=user, role='admin',
                ).exists():
                    raise CommandError('Fixture slug belongs to another project; nothing changed.')
                self.stdout.write(f'Kept project {project.pk}; no reset performed.')
                return
            ProjectMembership.objects.create(project=project, user=user, role='admin')
            self._populate(project, date.today().year)
            self.stdout.write(f'Created project {project.pk}: {project.name}.')

    @staticmethod
    def _populate(project: Project, year: int) -> None:
        season = Season.objects.create(
            project=project, start_date=date(year, 1, 1), end_date=date(year, 12, 31),
        )
        with geometry_creation_season(season):
            location = Location.objects.create(
                project=project, name='Reihengarten', length_m=14, width_m=8,
            )
            field = Field.objects.create(
                project=project, location=location, name='Reihenparzelle', length_m=12, width_m=6,
            )
            long_bed = Bed.objects.create(
                project=project, field=field, name='Langes Beet · 16 m² Teilfläche',
                length_m=Decimal('10'), width_m=Decimal('1.88'),
            )
            wide_bed = Bed.objects.create(
                project=project, field=field, name='Breites Beet · 3,6 m²',
                length_m=Decimal('1.2'), width_m=Decimal('3'),
            )
        carrot = Crop.objects.create(
            project=project, name='Reihenmöhre', cultivation_type='direct_sowing',
            growth_duration_days=70,
            row_spacing_m=Decimal('0.25'), distance_within_row_m=Decimal('0.04'),
        )
        for bed, area in ((long_bed, Decimal('16')), (wide_bed, Decimal('3.6'))):
            PlantingPlan.objects.create(
                project=project, bed=bed, crop=carrot, season=season,
                planting_date=date(year, 5, 15),
                cultivation_type='direct_sowing', area_usage_sqm=area,
            )
