"""Prepare isolated schematic fields for graphical layout acceptance (#913)."""

from datetime import date, timedelta
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.core.management.base import CommandError, CommandParser
from django.db import transaction

from farm.management.commands.seed_library_import_acceptance import Command as LocalFixtureCommand
from farm.models import (
    Bed,
    Crop,
    CropLoss,
    Field,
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

MARKER = 'Synthetic graphical layout acceptance fixture v1.'
CAPACITY_PARCEL = 'Capacity beds'
# Four 1.2 m beds fit side by side in the Graphic's automatic arrangement (#2397).
CAPACITY_PARCEL_SIZE_M = {'width_m': 10, 'length_m': 6}


class Command(LocalFixtureCommand):
    help = 'Preview or create an isolated graphical layout test project without resetting data.'

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument('--username', required=True)
        parser.add_argument('--database-name', required=True)
        scenario = parser.add_mutually_exclusive_group()
        scenario.add_argument(
            '--include-plant-moves',
            action='store_true',
            help='Create a separate fixture with clean and recorded individual plants.',
        )
        scenario.add_argument('--include-multiselection', action='store_true',
                            help='Create a separate fixture for group selection.')
        scenario.add_argument('--planting-editors', action='store_true',
                            help='Create a fixture for area, row and individual editing.')
        scenario.add_argument('--automatic-bed-layouts', action='store_true',
                             help='Create area plans on measured beds, including capacity cases.')
        parser.add_argument('--apply', action='store_true')

    def handle(self, *args: object, **options: object) -> None:
        engine, host, name = self.validate_database(str(options['database_name']))
        user = get_user_model().objects.filter(username=options['username'], is_active=True).first()
        if user is None:
            raise CommandError('An existing active local user is required.')
        self.stdout.write(f'Target: {engine}, host={host or "local file"}, database={name}.')
        selection = options['include_multiselection']
        moves = options['include_plant_moves']
        editors = options['planting_editors']
        automatic = options['automatic_bed_layouts']
        if not options['apply']:
            self._preview_fixture(selection, moves, editors, automatic)
            return
        slug = 'local-graphic-selection' if selection else 'local-graphical-layout'
        title = 'Graphic multi-selection' if selection else 'Graphical layout acceptance'
        if moves:
            slug, title = 'local-graphic-plant-moves', 'Graphic plant moves'
        if editors:
            slug, title = 'local-graphic-planting-editors', 'Graphic planting editors'
        if automatic:
            slug, title = 'local-automatic-bed-layouts', 'Automatic bed layouts'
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
                if automatic:
                    self._add_capacity_beds(project)
                return
            ProjectMembership.objects.create(project=project, user=user, role='admin')
            self._populate_fixture(project, selection, moves, editors, automatic)

    def _populate_fixture(self, project: Project, selection, moves, editors, automatic) -> None:
        if automatic:
            self._populate_automatic_bed(project)
            self.stdout.write(f'Created project {project.pk}. Open Graphic on today’s date.')
            return
        if selection or moves or editors:
            self._populate_selection(project)
            if editors:
                self._populate_planting_editors(project)
            if moves:
                self._populate_move_records(project)
            self.stdout.write(f'Created project {project.pk}: {project.name}.')
            self.stdout.write('Choose Crops or Crops & tasks with today’s date.')
            return
        self._populate_schematic(project)
        self.stdout.write(f'Created project {project.pk}: {project.name}.')

    @staticmethod
    def _populate_automatic_bed(project: Project) -> None:
        today = date.today()
        season = Season.objects.create(project=project, start_date=date(today.year, 1, 1),
                                       end_date=date(today.year, 12, 31))
        with geometry_creation_season(season):
            site = Location.objects.create(project=project, name='Market garden')
            field = Field.objects.create(project=project, location=site, name='Vegetables',
                                         width_m=6, length_m=12)
            bed = Bed.objects.create(project=project, field=field, name='Strip bed',
                                     width_m=1.2, length_m=10)
        for name, area in [('Carrot', 6), ('Lettuce', 3), ('Radish', 3)]:
            crop = Crop.objects.create(project=project, name=name, growth_duration_days=60,
                                       row_spacing_m=0.25, distance_within_row_m=0.1)
            PlantingPlan.objects.create(project=project, season=season, crop=crop, bed=bed,
                                        planting_date=today, cultivation_type='direct_sowing',
                                        area_usage_sqm=area)
        Command._create_capacity_beds(project, season, site)

    def _add_capacity_beds(self, project: Project) -> None:
        """Add the capacity beds to a kept project; existing beds and plans stay untouched."""
        today = date.today()
        season = project.seasons.filter(start_date__lte=today, end_date__gte=today).first()
        vegetables = Field.objects.filter(project=project, name='Vegetables').first()
        if season is None or vegetables is None:
            self.stdout.write('Capacity beds skipped: no current season or “Vegetables” parcel.')
            return
        added = Command._create_capacity_beds(project, season, vegetables.location)
        self.stdout.write(
            f'Added capacity beds: {", ".join(added)}.' if added
            else 'Capacity beds already exist.')

    @staticmethod
    def _create_capacity_beds(project: Project, season: Season, site: Location) -> list[str]:
        """Synthetic bed capacity cases (#2313), written past the save checks on purpose.

        The beds get a parcel of their own, so the Graphic draws each of them apart from the
        strip bed (#2397). Beds a kept project already has, in any parcel, are not repeated.

        Overfull bed: two concurrent firm 4 m² plans on 6 m² (legacy invalid data).
        Succession bed: a follow-up in its predecessor's soft harvest stage (permitted).
        Fragmented bed: enough total area, but a fixed layout splits the free strips.
        Incomplete data bed: a crop without durations, so no occupancy period.
        """
        today = date.today()
        existing = set(Bed.objects.filter(project=project).values_list('name', flat=True))
        added: list[str] = []
        parcel: Field | None = None

        def bed(name: str) -> Bed | None:
            nonlocal parcel
            if name in existing:
                return None
            added.append(name)
            with geometry_creation_season(season):
                if parcel is None:
                    parcel, _ = Field.objects.get_or_create(
                        project=project, name=CAPACITY_PARCEL,
                        defaults={'location': site, **CAPACITY_PARCEL_SIZE_M},
                    )
                return Bed.objects.create(project=project, field=parcel, name=name,
                                          width_m=1.2, length_m=5)

        def plan(target: Bed, crop: str, area: float, planting: date,
                 durations: dict[str, int] | None = None,
                 layout: dict[str, float | str] | None = None) -> None:
            if durations is None:
                durations = {'growth_duration_days': 60}
            PlantingPlan.objects.create(
                project=project, season=season, bed=target, planting_date=planting,
                crop=Crop.objects.get_or_create(project=project, name=crop, defaults={
                    'row_spacing_m': 0.25, 'distance_within_row_m': 0.1, **durations,
                })[0],
                cultivation_type='direct_sowing', area_usage_sqm=area, layout=layout or {},
            )

        if overfull := bed('Overfull bed'):
            plan(overfull, 'Spinach', 4, today)
            plan(overfull, 'Chard', 4, today - timedelta(days=10))
        if succession := bed('Succession bed'):
            plan(succession, 'Early lettuce', 6, today - timedelta(days=60),
                 durations={'growth_duration_days': 40, 'harvest_duration_days': 40})
            plan(succession, 'Kale', 6, today)
        if fragmented := bed('Fragmented bed'):
            plan(fragmented, 'Kohlrabi', 1.2, today,
                 layout={'kind': 'area', 'x_m': 0, 'y_m': 2, 'width_m': 1.2, 'length_m': 1})
            plan(fragmented, 'Beetroot', 3.6, today)
        if incomplete := bed('Incomplete data bed'):
            plan(incomplete, 'Unknown timing', 2, today, durations={})
        return added

    @staticmethod
    def _populate_schematic(project: Project) -> None:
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

    def _preview_fixture(self, selection, moves, editors, automatic):
        if automatic:
            description = ('one 10 × 1.2 m bed with three area allocations, plus overfull, '
                           'succession, fragmented and incomplete-data beds in a parcel of '
                           'their own (also added to a kept project).')
        elif editors:
            description = ('a separate project with carrot area and row layouts, an apple variety '
                           'with a stored canopy and pending stem, beetroot and a crop with '
                           'unknown spacing.')
        elif moves:
            description = ('a separate plant-move project with annual and perennial plants, '
                           'pending plants, a harvest allocation, a task, losses and an '
                           'actual date.')
        elif selection:
            description = ('a separate selection project with two parcels, three beds, '
                           'three placed layouts and one plan with two individual stems.')
        else:
            description = ('one dedicated project, one location, three unsaved fields and '
                           'three beds with mixed proportions and long names. No changes made.')
        self.stdout.write(f'Preview only: {description}')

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

    @staticmethod
    def _populate_planting_editors(project: Project) -> None:
        season = project.seasons.get()
        today = date.today()
        bed = Bed.objects.get(project=project, name='Other layout')
        carrots = Crop.objects.get(project=project, name='Selection carrots')
        PlantingPlan.objects.create(
            project=project, season=season, crop=carrots, bed=bed, planting_date=today,
            cultivation_type='direct_sowing', area_usage_sqm=3, row_count=4, row_length_m=3,
            layout={'kind': 'rows', 'x_m': 0.25, 'y_m': 2, 'width_m': 1, 'length_m': 3},
        )
        apple = Crop.objects.create(
            project=project, name='Apple', variety='Topaz', life_cycle='perennial',
            planning_type='perennial',
            standing_time_years=12,
            cultivation_types=['purchased_transplant'], row_spacing_m=4.5, distance_within_row_m=4,
            estimated_canopy_diameter_m=3.8,
        )
        PlantingPlan.objects.create(
            project=project, season=season, crop=apple, parcel=bed.field, planting_date=today,
            cultivation_type='purchased_transplant', estimated_canopy_diameter_m=3.8,
            individual_count=2,
            individual_positions=[{'id': str(uuid4()), 'x_m': 2, 'y_m': 3}],
        )
        Crop.objects.create(
            project=project, name='Beetroot', growth_duration_days=70,
            cultivation_types=['direct_sowing'], row_spacing_m=0.3, distance_within_row_m=0.1,
        )
        Crop.objects.create(
            project=project, name='Custom crop', cultivation_types=['direct_sowing'],
        )

    @staticmethod
    def _populate_move_records(project: Project) -> None:
        """Plans for moving saved plants (#2126).

        The harvested and the dated apple plans split when one plant moves (the
        harvest by plant count) and merge again when it moves back. The cherry
        plan's manual task and loss stay with it and keep a returning plant in a
        plan of its own; the pear plan's percentage loss cannot follow a split.
        """
        season = project.seasons.get()
        north, south = (
            Field.objects.get(project=project, name=name) for name in ('North', 'South')
        )
        crop = Crop.objects.create(project=project, name='Orchard apple', life_cycle='perennial',
                                   planning_type='perennial',
                                   standing_time_years=12, cultivation_types=['pre_cultivation'],
                                   estimated_canopy_diameter_m=4)
        values = dict(
            project=project,
            season=season,
            crop=crop,
            parcel=north,
            planting_date=date.today(),
            cultivation_type='pre_cultivation',
            estimated_canopy_diameter_m=4,
        )
        recorded = PlantingPlan.objects.create(**values, individual_count=3, individual_positions=[
            {'id': str(uuid4()), 'x_m': 7, 'y_m': y} for y in (4, 6)
        ])
        harvest = HarvestRecord.objects.create(
            project=project, crop=crop, date=date.today(), quantity=5, unit='kg'
        )
        HarvestAllocation.objects.create(
            project=project, harvest=harvest, planting_plan=recorded, quantity=5
        )
        PlantingPlan.objects.create(
            **values,
            actual_transplanting_date=date.today(),
            individual_positions=[{'id': str(uuid4()), 'x_m': 7, 'y_m': y} for y in (8, 9)],
        )
        for name, x_m, stems, unit, extent in (('Orchard pear', 2, (3, 6), 'percent', 50),
                                               ('Orchard cherry', 6, (2, 5, 8), 'plants', 1)):
            other = Crop.objects.create(project=project, name=name, life_cycle='perennial',
                                        planning_type='perennial',
                                        standing_time_years=12,
                                        cultivation_types=['pre_cultivation'],
                                        estimated_canopy_diameter_m=3)
            plan = PlantingPlan.objects.create(**{
                **values, 'crop': other, 'parcel': south, 'estimated_canopy_diameter_m': 3,
            }, individual_positions=[{'id': str(uuid4()), 'x_m': x_m, 'y_m': y} for y in stems])
            CropLoss.objects.create(project=project, planting_plan=plan, date=date.today(),
                                    cause='pests', loss_type='partial', extent_unit=unit,
                                    extent_value=extent)
        Task.objects.create(
            project=project,
            season=season,
            planting_plan=plan,
            title='Inspect orchard stakes',
            due_date=date.today(),
        )
