"""Prepare private fixtures for portable crop supplier offers (#1986, #2000, #2001)."""

from django.contrib.auth import get_user_model
from django.core.management.base import CommandError, CommandParser
from django.db import transaction

from farm.history.project_restore import ensure_project_checkpoint
from farm.management.commands.seed_library_import_acceptance import Command as LocalFixtureCommand
from farm.models import Crop, CropSupplierData, Project, ProjectMembership, Supplier

MARKER = 'Synthetic portable crop suppliers acceptance fixture; private local test data.'


class Command(LocalFixtureCommand):
    help = 'Preview or create isolated source and target projects for a crop export and import.'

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
                'Preview only: one source project with two seed suppliers, complete offers '
                'in EUR and CHF on two carrot varieties, a parsnip variety with the same '
                'name as a carrot variety, and one empty target project. '
                'Existing projects and offers are kept.'
            )
            return

        with transaction.atomic():
            for role in ('source', 'target'):
                project, created = Project.objects.get_or_create(
                    slug=f'ofp-local-portable-crop-suppliers-{user.pk}-{role}',
                    defaults={
                        'name': f'Portable crop suppliers ({role})',
                        'description': MARKER,
                    },
                )
                if created:
                    ProjectMembership.objects.create(project=project, user=user, role='admin')
                    if role == 'source':
                        self._populate_source(project)
                    ensure_project_checkpoint(project, user_name=user.username)
                elif project.description != MARKER or not ProjectMembership.objects.filter(
                    project=project, user=user, role='admin',
                ).exists():
                    raise CommandError('Fixture slug has different ownership; nothing changed.')
                self.stdout.write(f'{role.capitalize()} project {project.pk}: {project.name}.')

    @staticmethod
    def _populate_source(project: Project) -> None:
        preferred = Supplier.objects.create(
            project=project, name='Saatgut, Nord; "Bio"', homepage_url='https://nord.example.invalid',
        )
        other = Supplier.objects.create(project=project, name='Sementes, Coração')
        name = 'Synthetic carrot'
        Crop.objects.create(project=project, name=name)
        early = Crop.objects.create(
            project=project, name=name, variety='Early', supplier=preferred,
            selected_seed_demand_supplier=preferred,
        )
        late = Crop.objects.create(project=project, name=name, variety='Late')
        CropSupplierData.objects.create(
            project=project, crop=early, supplier=preferred, seed_status='organic',
            seed_exemption_status='not_required', germination_rate=92,
            supplier_product_name='Karotte Early, 100 Korn',
            supplier_product_url='https://nord.example.invalid/karotte?size=100',
            notes='Quelle: Katalog 2026; "Bio", Nachbau möglich',
            package_currency='EUR', packaging_sizes=[
                {'size_value': 100, 'size_unit': 'seeds', 'price': '4.0000'},
                {'size_value': 10, 'size_unit': 'g', 'price': '0.0000'},
                {'size_value': 50, 'size_unit': 'g', 'price': None},
            ],
        )
        CropSupplierData.objects.create(
            project=project, crop=early, supplier=other, seed_status='conventional',
            seed_exemption_status='approved', package_currency='CHF', packaging_sizes=[
                {'size_value': 0.5, 'size_unit': 'g', 'price': '3.5000'},
                {'size_value': 1000, 'size_unit': 'seeds', 'price': '12.9000'},
            ],
        )
        CropSupplierData.objects.create(project=project, crop=late, supplier=other)
        # The same readable variety name under another crop (workbook dropdowns, #2001).
        parsnip = Crop.objects.create(project=project, name='Synthetic parsnip', variety='Early')
        CropSupplierData.objects.create(
            project=project, crop=parsnip, supplier=preferred, package_currency='EUR',
            packaging_sizes=[{'size_value': 5, 'size_unit': 'g', 'price': '2.5000'}],
        )
