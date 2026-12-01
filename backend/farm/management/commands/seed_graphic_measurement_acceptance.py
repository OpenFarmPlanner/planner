"""Prepare a private synthetic area for checking stale Graphic measurements."""

from datetime import date

from django.contrib.auth import get_user_model
from django.core.management.base import CommandError, CommandParser
from django.db import transaction

from farm.management.commands.seed_library_import_acceptance import Command as LocalFixtureCommand
from farm.models import Bed, Field, Location, Project, ProjectMembership, Season
from farm.services.growing_area_geometry import geometry_creation_season

MARKER = 'Synthetic two-tab Graphic measurement acceptance fixture.'


class Command(LocalFixtureCommand):
    help = 'Preview or create a private project for testing Graphic measurements in two tabs.'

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
            self.stdout.write('Preview only: a private site with an unused 18 × 15 m parcel.')
            return
        with transaction.atomic():
            project, created = Project.objects.get_or_create(
                slug=f'local-graphic-measurements-{user.pk}',
                defaults={'name': 'Grafikmaße in zwei Tabs', 'description': MARKER},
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
            site = Location.objects.create(project=project, name='Maßhof', length_m=32, width_m=22)
            parcel = Field.objects.create(
                project=project, location=site, name='Zwei-Tab-Parzelle', length_m=18, width_m=15,
            )
            for name in ('Nordbeet', 'Südbeet'):
                Bed.objects.create(project=project, field=parcel, name=name, length_m=4, width_m=1)
