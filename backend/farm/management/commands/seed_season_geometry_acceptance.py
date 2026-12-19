"""Prepare private synthetic data for season-effective growing-area acceptance."""

from datetime import date
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.management.base import CommandError, CommandParser
from django.db import transaction

from farm.management.commands.seed_library_import_acceptance import Command as LocalFixtureCommand
from farm.models import (
    Bed,
    Crop,
    Field,
    GrowingAreaGeometryVersion,
    HarvestAllocation,
    HarvestRecord,
    Location,
    PlantingPlan,
    Project,
    ProjectMembership,
    Season,
    Task,
)
from farm.services.growing_area_geometry import geometry_creation_season

MARKER = 'Synthetic season-effective geometry acceptance fixture.'
Version = GrowingAreaGeometryVersion


class Command(LocalFixtureCommand):
    help = 'Preview or create a private project for checking season-effective removal and resize.'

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
                'Preview only: one private project with four seasons, '
                'late observations, a same-season setup, and safe and protected changes.'
            )
            return
        with transaction.atomic():
            project, created = Project.objects.get_or_create(
                slug=f'local-season-geometry-{user.pk}',
                defaults={'name': 'Saisonflächen testen', 'description': MARKER},
            )
            if not created:
                if project.description != MARKER or not ProjectMembership.objects.filter(
                    project=project, user=user, role='admin',
                ).exists():
                    raise CommandError('Fixture slug belongs to another project; nothing changed.')
                self.stdout.write(
                    f'Kept project {project.pk} with its edits. '
                    'Use another local test account for a fresh mixed spring/autumn example.'
                )
                return
            ProjectMembership.objects.create(project=project, user=user, role='admin')
            self._populate(project, date.today().year)
            self.stdout.write(f'Created project {project.pk}: {project.name}.')

    @staticmethod
    def _populate(project: Project, year: int) -> None:
        seasons = {
            value: Season.objects.create(
                project=project, start_date=date(value, 1, 1), end_date=date(value, 12, 31),
            )
            for value in range(year - 1, year + 3)
        }
        location = Location.objects.create(
            project=project, name='Saisongarten', length_m=24, width_m=14,
        )
        field = Field.objects.create(
            project=project, location=location, name='Nord', length_m=20, width_m=10,
        )
        beds = {
            key: Bed.objects.create(
                project=project, field=field, name=name, length_m=10, width_m=1,
            )
            for key, name in (
                ('late', 'Spät erfasstes Beet'),
                ('harvested', 'Beet mit Frühlingsernte'),
                ('future_plan', 'Beet mit Herbstplanung'),
                ('perennial', 'Beet mit Dauerkultur'),
            )
        }
        Version.objects.filter(project=project, bed__in=beds.values()).update(
            effective_from=date(year, 11, 6),
        )
        with geometry_creation_season(seasons[year]):
            Bed.objects.create(
                project=project, field=field, name='Ungenutztes neues Beet', length_m=10, width_m=1,
            )
        with geometry_creation_season(seasons[year + 1]):
            Bed.objects.create(
                project=project, field=field, name='Beet der nächsten Saison',
                length_m=10, width_m=1,
            )
        lettuce = Crop.objects.create(
            project=project, name='Salat', life_cycle='annual', growth_duration_days=45,
            harvest_duration_days=14,
        )
        perennial = Crop.objects.create(
            project=project, name='Erdbeeren', life_cycle='perennial',
            planning_type='perennial', growth_duration_days=45,
            harvest_duration_days=14, annual_harvest_window='06-01/07-15',
        )
        PlantingPlan.objects.create(
            project=project, bed=beds['late'], crop=lettuce, season=seasons[year - 1],
            planting_date=date(year - 1, 4, 1), area_usage_sqm=Decimal('8'),
        )
        # An earlier season in which the spring-harvest bed is still available (#2130).
        PlantingPlan.objects.create(
            project=project, bed=beds['harvested'], crop=lettuce, season=seasons[year - 1],
            planting_date=date(year - 1, 4, 1), area_usage_sqm=Decimal('8'),
            notes='Vorjahressatz auf demselben Beet',
        )
        harvested = PlantingPlan.objects.create(
            project=project, bed=beds['harvested'], crop=lettuce, season=seasons[year],
            planting_date=date(year, 4, 1), actual_sowing_date=date(year, 4, 1),
            recorded_harvest_end_date=date(year, 6, 10), area_usage_sqm=Decimal('8'),
        )
        harvest = HarvestRecord.objects.create(
            project=project, crop=lettuce, date=date(year, 6, 10), quantity=Decimal('2'), unit='kg',
        )
        HarvestAllocation.objects.create(
            project=project, harvest=harvest, planting_plan=harvested, quantity=Decimal('2'),
        )
        autumn = PlantingPlan.objects.create(
            project=project, bed=beds['harvested'], crop=lettuce, season=seasons[year + 1],
            planting_date=date(year + 1, 9, 1), area_usage_sqm=Decimal('4'),
            notes='Herbstsatz auf demselben Beet',
        )
        Task.objects.create(
            project=project, planting_plan=harvested, field=field, season=seasons[year],
            title='Frühlingsernte wiegen', status='completed', due_date=harvest.date,
        )
        Task.objects.create(
            project=project, planting_plan=autumn, field=field, season=seasons[year + 1],
            title='Herbstsatz vorbereiten', status='pending', due_date=autumn.planting_date,
        )
        PlantingPlan.objects.create(
            project=project, bed=beds['future_plan'], crop=lettuce, season=seasons[year + 1],
            planting_date=date(year + 1, 9, 1), area_usage_sqm=Decimal('4'),
        )
        PlantingPlan.objects.create(
            project=project, bed=beds['perennial'], crop=perennial, season=seasons[year - 1],
            planting_date=date(year - 1, 4, 1), actual_transplanting_date=date(year - 1, 4, 1),
            recorded_harvest_end_date=date(year - 1, 7, 15), area_usage_sqm=Decimal('3'),
        )

        with geometry_creation_season(seasons[year + 1]):
            planned_site = Location.objects.create(
                project=project, name='Planungsgarten', length_m=60, width_m=20,
            )
            root_vegetables = Field.objects.create(
                project=project, location=planned_site, name='Wurzelgemüse', length_m=45, width_m=6,
            )
            for index in range(1, 5):
                bed = Bed.objects.create(
                    project=project, field=root_vegetables, name=f'Planbeet {index}',
                    length_m=10, width_m=1,
                )
                PlantingPlan.objects.create(
                    project=project, bed=bed, crop=lettuce, season=seasons[year + 1],
                    planting_date=date(year + 1, 4, 1), area_usage_sqm=Decimal('8'),
                )
