"""Private, repeatable fixtures for the consolidated supplier selection (#1999)."""

from datetime import date
from importlib import import_module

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

MARKER = 'Synthetic local supplier-selection fixture; private local test data.'
ADOPTION_MIGRATION = 'farm.migrations.0189_adopt_legacy_supplier_selection'


class Command(LocalFixtureCommand):
    help = 'Preview or create a project with legacy suppliers and seed-demand selections.'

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
                'Preview only: one private project with five crops covering legacy-only, '
                'adopted, conflicting and explicit supplier selections. Existing projects are kept.'
            )
            return
        with transaction.atomic():
            project, created = Project.objects.get_or_create(
                slug=f'ofp-local-supplier-selection-{user.pk}',
                defaults={'name': 'Supplier selection QA', 'description': MARKER},
            )
            if created:
                ProjectMembership.objects.create(project=project, user=user, role='admin')
                adopted = self._populate(project)
                ensure_project_checkpoint(project, user_name=user.username)
                self.stdout.write(
                    f'Legacy supplier adopted as selection for: {", ".join(adopted)}.'
                )
            elif project.description != MARKER or not ProjectMembership.objects.filter(
                project=project, user=user, role='admin',
            ).exists():
                raise CommandError('Fixture slug has different ownership; nothing changed.')
            self.stdout.write(f'{project.pk}: {project.name}')

    @staticmethod
    def _populate(project: Project) -> list[str]:
        year = date.today().year
        season = Season.objects.create(
            project=project, start_date=date(year, 1, 1), end_date=date(year, 12, 31),
        )
        location = Location.objects.create(project=project, name='Test garden')
        field = Field.objects.create(project=project, location=location, name='North')
        bed = Bed.objects.create(project=project, field=field, name='Test bed', area_sqm=100)
        north = Supplier.objects.create(project=project, name='Saatgut Nord')
        south = Supplier.objects.create(project=project, name='Saatgut Süd')
        east = Supplier.objects.create(project=project, name='Saatgut Ost')
        packages = {north: 5, south: 25}
        # name: (legacy supplier, explicit selection, offers)
        layout = {
            'Karotte': (north, None, (north, south)),
            'Bohne': (north, south, (north, south)),
            'Erbse': (east, None, (north, south)),
            'Kresse': (east, None, ()),
            'Salat': (None, None, (south,)),
        }
        for day, (name, (legacy, selected, offers)) in enumerate(layout.items(), start=1):
            crop = Crop.objects.create(
                project=project, name=name, supplier=legacy,
                selected_seed_demand_supplier=selected, cultivation_types=['direct_sowing'],
                seed_rate_direct_value=2, seed_rate_direct_unit='g_per_m2',
            )
            for supplier in offers:
                CropSupplierData.objects.create(
                    project=project, crop=crop, supplier=supplier,
                    packaging_sizes=[{'size_value': packages[supplier], 'size_unit': 'g'}],
                )
            PlantingPlan.objects.create(
                project=project, season=season, crop=crop, bed=bed, area_usage_sqm=4,
                planting_date=date(year, 4, day), cultivation_type='direct_sowing',
            )
        # The rows above are the pre-migration state; run the migration's own
        # adoption rule on this project only.
        adopt = import_module(ADOPTION_MIGRATION).adopt_legacy_supplier_selection
        adopted_ids = adopt(Crop, CropSupplierData, project_id=project.pk)
        return list(
            Crop.objects.filter(pk__in=adopted_ids).order_by('name').values_list('name', flat=True)
        )
