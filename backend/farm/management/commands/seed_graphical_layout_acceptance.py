"""Prepare isolated schematic fields for graphical layout acceptance (#913)."""

from datetime import date
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.core.management.base import CommandError, CommandParser
from django.db import transaction

from farm.management.commands.seed_library_import_acceptance import Command as LocalFixtureCommand
from farm.models import Bed, Crop, Field, Location, PlantingPlan, Project, ProjectMembership, Season
from farm.services.growing_area_geometry import geometry_creation_season

MARKER = 'Synthetic graphical layout acceptance fixture v1.'


class Command(LocalFixtureCommand):
    help = 'Preview or create an isolated graphical layout test project without resetting data.'

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument('--username', required=True)
        parser.add_argument('--database-name', required=True)
        parser.add_argument('--include-multiselection', action='store_true',
                            help='Create a separate fixture for group selection.')
        parser.add_argument('--apply', action='store_true')

    def handle(self, *args: object, **options: object) -> None:
        engine, host, name = self.validate_database(str(options['database_name']))
        user = get_user_model().objects.filter(username=options['username'], is_active=True).first()
        if user is None:
            raise CommandError('An existing active local user is required.')
        self.stdout.write(f'Target: {engine}, host={host or "local file"}, database={name}.')
        selection = options['include_multiselection']
        if not options['apply'] and selection:
            self.stdout.write(
                'Preview only: a separate selection project with two parcels, three beds, '
                'three placed layouts and one plan with two individual stems.'
            )
            return
        if not options['apply']:
            self.stdout.write(
                'Preview only: one dedicated project, one location, three unsaved fields '
                'and three beds with mixed proportions and long names. No changes made.'
            )
            return
        slug = 'local-graphic-selection' if selection else 'local-graphical-layout'
        title = 'Graphic multi-selection' if selection else 'Graphical layout acceptance'
        with transaction.atomic():
            project, created = Project.objects.get_or_create(
                slug=f'{slug}-{user.pk}', defaults={'name': title, 'description': MARKER},
            )
            if not created:
                if project.description != MARKER or not ProjectMembership.objects.filter(
                    project=project, user=user, role='admin',
                ).exists():
                    raise CommandError('Fixture slug belongs to another project; nothing changed.')
                self.stdout.write(f'Kept project {project.pk}; no reset performed.')
                return
            ProjectMembership.objects.create(project=project, user=user, role='admin')
            if selection:
                self._populate_selection(project)
                self.stdout.write(f'Created project {project.pk}: {project.name}.')
                self.stdout.write('Choose Planting details with today’s date.')
                return
            location = Location.objects.create(project=project, name='Schematic layout')
            for index, width, length, bed_width, bed_length in [
                (1, 10, 20, 2, 15), (2, 24, 10, 18, 3), (3, 8, 8, 4, 4),
            ]:
                field = Field.objects.create(
                    project=project, location=location, name=f'Plot {index}',
                    width_m=width, length_m=length,
                )
                Bed.objects.create(
                    project=project, field=field, name=f'Bed {index} with a long readable name',
                    width_m=bed_width, length_m=bed_length,
                )
            self.stdout.write(f'Created project {project.pk}: {project.name}.')

    @staticmethod
    def _populate_selection(project: Project) -> None:
        today = date.today()
        season = Season.objects.create(project=project, start_date=date(today.year, 1, 1),
                                       end_date=date(today.year, 12, 31))
        with geometry_creation_season(season):
            site = Location.objects.create(
                project=project, name='Selection garden', width_m=30, length_m=24,
            )
            north, south = [
                Field.objects.create(
                    project=project, location=site, name=name, width_m=9, length_m=11,
                )
                for name in ('North', 'South')
            ]
            beds = [
                Bed.objects.create(project=project, field=field, name=name, width_m=3, length_m=6)
                for field, name in [(north, 'Layouts'), (north, 'Stems'), (south, 'Other layout')]
            ]
        crop = Crop.objects.create(
            project=project, name='Selection carrots', growth_duration_days=70,
            row_spacing_m=0.25, distance_within_row_m=0.1,
        )
        plan = dict(project=project, season=season, crop=crop, planting_date=today,
                    cultivation_type='direct_sowing')
        for bed, y in [(beds[0], 0.3), (beds[0], 1.5), (beds[2], 0.3)]:
            PlantingPlan.objects.create(**plan, bed=bed, area_usage_sqm=1, layout={
                'kind': 'area', 'x_m': 0.5, 'y_m': y, 'width_m': 1, 'length_m': 1,
            })
        PlantingPlan.objects.create(
            **plan, bed=beds[1], individual_bed=True, individual_count=2,
            individual_positions=[{'id': str(uuid4()), 'x_m': 1, 'y_m': y} for y in (1, 3)],
        )
