"""Private, repeatable fixtures for seed-demand correction links."""

from datetime import date

from django.contrib.auth import get_user_model
from django.core.management.base import CommandError, CommandParser
from django.db import transaction

from farm.history.project_restore import ensure_project_checkpoint
from farm.management.commands.seed_library_import_acceptance import Command as LocalFixtureCommand
from farm.models import (
    Bed,
    Crop,
    CropSupplierData,
    Field,
    Location,
    PlantingPlan,
    Project,
    ProjectMembership,
    Season,
    Supplier,
)

MARKER = 'Synthetic local seed-demand correction fixtures.'


class Command(LocalFixtureCommand):
    help = 'Preview or create seed-demand examples with and without project suppliers.'

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument('--username', required=True)
        parser.add_argument('--database-name', required=True)
        parser.add_argument('--apply', action='store_true')

    def handle(self, *args, **options) -> None:
        engine, host, database = self.validate_database(options['database_name'])
        user = get_user_model().objects.filter(username=options['username'], is_active=True).first()
        if user is None:
            raise CommandError('An existing active local user is required.')
        self.stdout.write(f'Target: {engine}, host={host or "local file"}, database={database}.')
        if not options['apply']:
            self.stdout.write(
                'Preview only: two private projects with seed-demand blockers and supplier offers.'
            )
            return
        with transaction.atomic():
            for kind in ('offers', 'empty'):
                project, created = Project.objects.get_or_create(
                    slug=f'local-seed-demand-{kind}-{user.pk}',
                    defaults={'name': f'Seed demand QA ({kind})', 'description': MARKER},
                )
                if created:
                    ProjectMembership.objects.create(project=project, user=user, role='admin')
                    self._populate(project, with_offers=kind == 'offers')
                    ensure_project_checkpoint(project, user_name=user.username)
                elif (
                    project.description != MARKER
                    or not ProjectMembership.objects.filter(
                        project=project,
                        user=user,
                        role='admin',
                    ).exists()
                ):
                    raise CommandError('Existing fixture has different ownership.')
                self.stdout.write(f'{project.pk}: {project.name}')

    @staticmethod
    def _populate(project: Project, *, with_offers: bool) -> None:
        year = date.today().year
        season = Season.objects.create(
            project=project, start_date=date(year, 1, 1), end_date=date(year, 12, 31)
        )
        location = Location.objects.create(project=project, name='Test garden')
        field = Field.objects.create(project=project, location=location, name='North')
        bed = Bed.objects.create(project=project, field=field, name='Test bed', area_sqm=100)
        carrot = Crop.objects.create(
            project=project,
            name='Karotte',
            cultivation_types=['direct_sowing'],
            seed_rate_direct_value=2,
            seed_rate_direct_unit='g_per_lfm',
        )
        pea = Crop.objects.create(
            project=project,
            name='Erbse',
            cultivation_types=['direct_sowing'],
            seed_rate_direct_value=1,
            seed_rate_direct_unit='seeds_per_plant',
            thousand_kernel_weight_g=180,
        )
        cress = Crop.objects.create(
            project=project,
            name='Kresse',
            cultivation_types=['direct_sowing'],
            seed_rate_direct_value=2,
            seed_rate_direct_unit='g_per_m2',
        )
        lettuce = Crop.objects.create(
            project=project, name='Salat', cultivation_types=['direct_sowing']
        )
        for day, crop, area in [
            (1, carrot, None),
            (2, carrot, None),
            (3, pea, 2),
            (4, cress, 2),
            (5, lettuce, 1),
        ]:
            PlantingPlan.objects.create(
                project=project,
                season=season,
                crop=crop,
                bed=bed,
                area_usage_sqm=area,
                planting_date=date(year, 4, day),
                cultivation_type='direct_sowing',
            )
        if with_offers:
            north = Supplier.objects.create(project=project, name='Saatgut Nord')
            south = Supplier.objects.create(project=project, name='Saatgut Süd')
            CropSupplierData.objects.create(project=project, crop=pea, supplier=north)
            CropSupplierData.objects.create(project=project, crop=cress, supplier=north)
            CropSupplierData.objects.create(
                project=project,
                crop=cress,
                supplier=south,
                packaging_sizes=[{'size_value': 5, 'size_unit': 'g'}],
            )
