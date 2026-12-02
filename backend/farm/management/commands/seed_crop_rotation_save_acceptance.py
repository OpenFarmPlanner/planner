"""Prepare private synthetic crops for checking seed edits and rotation inheritance."""

from django.contrib.auth import get_user_model
from django.core.management.base import CommandError, CommandParser
from django.db import transaction

from crops.models import CropSpecies, PlantFamily
from farm.history.project_restore import ensure_project_checkpoint
from farm.management.commands.seed_library_import_acceptance import Command as LocalFixtureCommand
from farm.models import Crop, Project, ProjectMembership

MARKER = 'Synthetic crop rotation save acceptance fixture; private local test data.'


class Command(LocalFixtureCommand):
    help = 'Preview or create a private project with four crop rotation states.'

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
        if not PlantFamily.objects.filter(
            pk='Brassicaceae', default_rotation_break_years=4,
        ).exists():
            raise CommandError('The four-year Brassicaceae family default is required.')
        self.stdout.write(f'Target: {engine}, host={host or "local file"}, database={database}.')
        if not options['apply']:
            self.stdout.write(
                'Preview only: one private project with an explicit four-year break, a variety '
                'inheriting it, a four-year family default and an unset break. '
                'The existing species is referenced without changing it.'
            )
            return

        with transaction.atomic():
            project, created = Project.objects.get_or_create(
                slug=f'ofp-local-crop-rotation-save-{user.pk}-{species.pk}',
                defaults={'name': 'Crop rotation save acceptance', 'description': MARKER},
            )
            if not created:
                if project.description != MARKER or not ProjectMembership.objects.filter(
                    project=project, user=user, role='admin',
                ).exists():
                    raise CommandError('Fixture slug has different ownership; nothing changed.')
                self.stdout.write(f'Kept project {project.pk}; manual edits were not reset.')
                return

            ProjectMembership.objects.create(project=project, user=user, role='admin')
            for draft in (
                {'name': species.name, 'crop_species': species, 'rotation_break_years': 4},
                {'name': species.name, 'crop_species': species, 'variety': 'Synthetic inherits'},
                {'name': 'Synthetic family default', 'crop_family_id': 'Brassicaceae'},
                {'name': 'Synthetic unset break'},
            ):
                crop = Crop.objects.create(
                    project=project, cultivation_type='pre_cultivation',
                    cultivation_types=['pre_cultivation'], **draft,
                )
                self.stdout.write(f'Crop {crop.pk}: {crop.name} {crop.variety}'.rstrip())
            ensure_project_checkpoint(project, user_name=user.username)
        self.stdout.write(f'Open project {project.pk} in Cultures to edit seed requirements.')
