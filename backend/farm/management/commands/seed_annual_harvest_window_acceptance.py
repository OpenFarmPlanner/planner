"""Prepare private fixtures for a crop harvest reference and independent plan dates."""

from datetime import date

from django.contrib.auth import get_user_model
from django.core.management.base import CommandError, CommandParser
from django.db import transaction
from django.utils import timezone

from crops.models import CropSpecies
from farm.history.project_restore import ensure_project_checkpoint
from farm.management.commands.seed_library_import_acceptance import Command as LocalFixtureCommand
from farm.models import Bed, Crop, Field, Location, PlantingPlan, Project, ProjectMembership, Season
from farm.services.timing_windows import TimingWindow, replace_crop_timing_windows

MARKER = 'Synthetic annual harvest-window acceptance fixture.'


class Command(LocalFixtureCommand):
    help = 'Preview or create a private project for checking crop and plan harvest dates.'

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument('--username', required=True)
        parser.add_argument('--species-id', type=int, required=True)
        parser.add_argument('--database-name', required=True)
        parser.add_argument('--apply', action='store_true')

    def handle(self, *args: object, **options: object) -> None:
        engine, host, database = self.validate_database(str(options['database_name']))
        user = get_user_model().objects.filter(username=options['username'], is_active=True).first()
        species = CropSpecies.objects.filter(
            pk=options['species_id'], status=CropSpecies.STATUS_PUBLISHED,
        ).first()
        if user is None or species is None:
            raise CommandError('An active local user and existing published species are required.')
        self.stdout.write(f'Target: {engine}, host={host or "local file"}, database={database}.')
        if not options['apply']:
            self.stdout.write(
                'Preview only: one private project with a harvest reference and its variety, '
                'a duration-based crop, a perennial crop, and a plan without exact harvest dates.'
            )
            return

        with transaction.atomic():
            project, created = Project.objects.get_or_create(
                slug=f'ofp-local-annual-harvest-window-{user.pk}-{species.pk}',
                defaults={'name': 'Annual harvest window acceptance', 'description': MARKER},
            )
            if created:
                ProjectMembership.objects.create(project=project, user=user, role='admin')
                self._populate(project, species, user)
                ensure_project_checkpoint(project, user_name=user.username)
            elif project.description != MARKER or not ProjectMembership.objects.filter(
                project=project, user=user, role='admin',
            ).exists():
                raise CommandError('Fixture slug has different ownership; nothing changed.')
        self.stdout.write(f'Open project {project.pk}: {project.name}.')

    @staticmethod
    def _populate(project: Project, species: CropSpecies, user) -> None:
        sowing = TimingWindow.decade('direct_sowing', 3, 'early', 5, 'late')
        annual = Crop.objects.create(
            project=project, name=species.name, crop_species=species, life_cycle='annual',
            cultivation_type='direct_sowing', cultivation_types=['direct_sowing'],
            expected_yield=2, harvest_method='per_sqm',
        )
        replace_crop_timing_windows(annual, (
            sowing, TimingWindow.decade('harvest', 7, 'early', 9, 'late'),
        ))
        variety = Crop.objects.create(
            project=project, name=species.name, crop_species=species, variety='Synthetic inherits',
            cultivation_type='direct_sowing', cultivation_types=['direct_sowing'],
        )
        calculated = Crop.objects.create(
            project=project, name='Synthetic duration-based annual', life_cycle='annual',
            growth_duration_days=60, harvest_duration_days=14,
        )
        replace_crop_timing_windows(calculated, (sowing,))
        Crop.objects.create(
            project=project, name='Synthetic perennial', life_cycle='perennial',
            planning_type='perennial',
            standing_time_years=5, annual_harvest_window='06-20/08-10',
            first_harvest_delay_years=2,
        )
        location = Location.objects.create(project=project, name='Synthetic location')
        field = Field.objects.create(project=project, location=location, name='Synthetic field')
        bed = Bed.objects.create(
            project=project, field=field, name='Synthetic reference bed', width_m=2, length_m=8,
        )
        year = timezone.localdate().year
        season = Season.objects.create(
            project=project, start_date=date(year, 1, 1), end_date=date(year, 12, 31),
            created_by=user,
        )
        PlantingPlan.objects.create(
            project=project, season=season, crop=variety, bed=bed,
            planting_date=date(year, 4, 10), cultivation_type='direct_sowing',
            area_usage_sqm=2, created_by=user,
        )
