from __future__ import annotations

from collections import Counter
from copy import deepcopy
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from functools import partial
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.test import RequestFactory, TestCase
from rest_framework.test import APIClient

from accounts.models import UserProjectSettings
from config.languages import SUPPORTED_LANGUAGE_CODES, resolve_request_language
from crops.models import CropSpecies, CropSpeciesTranslation
from crops.services import find_species_by_common_name
from farm.models import (
    Bed,
    BedLayout,
    Crop,
    CropCompanion,
    CropSupplierData,
    CropTaskTemplate,
    CropTimingWindow,
    Field,
    FieldLayout,
    HarvestRecord,
    Location,
    PlantingPlan,
    Project,
    ProjectMembership,
    PublicCrop,
    Season,
    Supplier,
    Task,
)
from farm.services.bed_capacity import calculate_bed_capacity
from farm.services.crop_companions import CompanionService
from farm.services.crop_import.field_specs import seed_rate_value_constraint_error
from farm.services.crop_inheritance import (
    build_general_crop_index,
    get_general_crop,
    resolve_crop_field,
)
from farm.services.crop_rotation import (
    BREAK_SOURCE_CROP,
    BREAK_SOURCE_FAMILY,
    KIND_NO_BREAK,
    KIND_NO_FAMILY,
    KIND_NO_HISTORY,
    KIND_NUTRIENT_HINT,
    STATUS_ACCEPTED,
    STATUS_CONFLICT,
    STATUS_HINT,
    STATUS_INFO,
    STATUS_OK,
    RotationResult,
    RotationService,
    preview_season_copy,
    suggest_beds,
)
from farm.services.demo_features import FEATURE_TEXT
from farm.services.demo_project import (
    DEMO_ORCHARD_CROP_NAMES,
    DEMO_PROJECT_DESCRIPTION,
    DEMO_PROJECT_NAME,
    DEMO_PROJECT_NAME_EN,
    DEMO_PROJECT_SLUG,
    DEMO_ROTATION_GROUP_NAMES,
    DEMO_TEXT,
    GEOMETRY_DEMO_BEDS,
    GRAPHIC_DEMO_BEDS,
    GRAPHIC_DEMO_TASKS,
    DemoProjectResult,
    create_or_reset_demo_project,
    create_personal_demo_project,
    demo_current_year,
    get_demo_project_description,
    get_demo_project_name,
    is_demo_project_description,
    populate_demo_project,
    populate_public_demo_library_from_project,
    resolve_demo_language,
    resolve_demo_request_language,
)
from farm.services.germination_check import check_germination
from farm.services.growing_area_geometry import BedWidthIndex, resolve_geometry
from farm.services.parcel_rotation_copy import preview_parcel_rotation
from farm.services.plant_count import compute_plan_plant_count
from farm.services.seasons import build_planting_plan_copies
from farm.services.seed_demand import build_seed_demand_rows
from farm.services.tasks import generate_tasks_for_plans
from farm.services.timing_window_check import TimingWindowChecker
from farm.services.timing_windows import TimingWindow, validate_timing_window, window_contains
from farm.services.young_plant_demand import build_young_plant_demand_rows

User = get_user_model()


def _clock_at(day: date):
    """Freeze the server clock late in the day, when it is already tomorrow in UTC+14."""
    return patch(
        'farm.services.demo_project.timezone.now',
        return_value=datetime(day.year, day.month, day.day, 20, tzinfo=UTC),
    )


class DemoFeatureCoverageTests(TestCase):
    @classmethod
    def seed(cls) -> DemoProjectResult:
        with (
            patch("farm.services.demo_project.demo_current_year", return_value=2031),
            patch(
                "farm.services.demo_project.timezone.localdate",
                return_value=date(2031, 5, 15),
            ),
        ):
            return create_or_reset_demo_project()

    @classmethod
    def setUpTestData(cls) -> None:
        result = cls.seed()
        cls.project = result.project
        cls.user = result.user
        cls.today = date(2031, 5, 15)
        cls.season = Season.objects.get(project=cls.project, start_date__year=2031)

    def test_placed_crop_layouts_show_rows_and_a_placed_area(self) -> None:
        # #1582: a generated rows layout and a placed area, both inside their measured beds.
        placed = {
            plan.bed.name: plan for plan in PlantingPlan.objects.filter(
                project=self.project, season=self.season,
            ).exclude(layout={}).select_related("bed")
        }
        self.assertEqual(set(placed), {"Karotten 1", "Rote Bete"})
        carrots = placed["Karotten 1"]
        self.assertEqual(carrots.layout["kind"], "rows")
        # Three rows of 20 m at the inherited 4 cm in-row spacing: 1,500 plants.
        self.assertEqual(
            (carrots.row_count, carrots.row_length_m, carrots.area_usage_sqm),
            (3, Decimal("20.000"), Decimal("15.00")),
        )
        self.assertEqual(compute_plan_plant_count(carrots).count, 1500)
        beets = placed["Rote Bete"]
        self.assertEqual((beets.layout["kind"], beets.row_count), ("area", None))
        for plan in placed.values():
            layout = plan.layout
            self.assertLessEqual(layout["x_m"] + layout["width_m"], plan.bed.width_m)
            self.assertLessEqual(layout["y_m"] + layout["length_m"], plan.bed.length_m)

    def test_tasks_populate_all_origins_statuses_and_dashboard_date_groups(self) -> None:
        tasks = Task.objects.filter(project=self.project)
        self.assertEqual(
            set(tasks.values_list("origin", flat=True)), {"manual", "automatic", "template"}
        )
        manual = tasks.filter(origin="manual")
        self.assertEqual(manual.count(), 10)
        self.assertEqual(
            set(manual.values_list("status", flat=True)),
            {
                "pending",
                "in_progress",
                "completed",
                "cancelled",
            },
        )
        self.assertTrue(manual.filter(status="pending", due_date__lt=self.today).exists())
        self.assertTrue(manual.filter(due_date=self.today).exists())
        self.assertTrue(manual.filter(due_date__gt=self.today).exists())
        self.assertTrue(manual.filter(due_date__isnull=True, assigned_to__isnull=True).exists())
        self.assertTrue(manual.filter(field__isnull=False, crop__isnull=True).exists())
        self.assertTrue(manual.filter(crop__isnull=False, assigned_to=self.user).exists())
        self.assertFalse(tasks.filter(season__isnull=True).exists())
        self.assertTrue(tasks.filter(due_date_overridden=True, status="completed").exists())
        self.assertFalse(tasks.exclude(season__project=self.project).exists())

    def test_dashboard_work_remains_visible_in_november_and_at_year_boundaries(self) -> None:
        for today in [date(2031, 11, 6), date(2031, 12, 31), date(2032, 1, 1)]:
            with (
                self.subTest(today=today),
                patch("farm.services.demo_project.demo_current_year", return_value=today.year),
                patch("farm.services.demo_project.timezone.localdate", return_value=today),
            ):
                project = create_or_reset_demo_project().project
                season = project.seasons.get(start_date__year=today.year)
                manual = Task.objects.filter(project=project, season=season, origin="manual")
                self.assertEqual(manual.count(), 10)
                self.assertTrue(manual.filter(due_date=today, status="in_progress").exists())
                self.assertTrue(manual.filter(due_date__lt=today, status="pending").exists())
                self.assertTrue(manual.filter(due_date__gt=today, status="pending").exists())

    def test_rules_create_individually_completable_occurrences_without_duplicates(self) -> None:
        templates = CropTaskTemplate.objects.filter(project=self.project)
        self.assertEqual(templates.count(), 3)
        self.assertTrue(
            templates.filter(day_offset__lt=0, repeat_interval_days__isnull=True).exists()
        )
        self.assertTrue(templates.filter(repeat_until="harvest_end").exists())
        rule = templates.get(repeat_until="count")
        occurrences = Task.objects.filter(template=rule, season=self.season)
        plan = occurrences.order_by("planting_plan_id").first().planting_plan
        rows = list(occurrences.filter(planting_plan=plan).order_by("occurrence_index"))
        self.assertEqual([row.occurrence_index for row in rows], [0, 1, 2])
        rows[0].status = "completed"
        rows[0].save(update_fields=["status"])
        rows[1].status = "in_progress"
        rows[1].save(update_fields=["status"])
        original_ids = set(Task.objects.filter(project=self.project).values_list("pk", flat=True))
        generate_tasks_for_plans(self.project.planting_plans.select_related("crop", "season"))
        self.assertEqual(
            set(Task.objects.filter(project=self.project).values_list("pk", flat=True)),
            original_ids,
        )
        rows[0].refresh_from_db()
        rows[1].refresh_from_db()
        self.assertEqual((rows[0].status, rows[1].status), ("completed", "in_progress"))

    def test_crop_metadata_is_inherited_and_windows_are_valid(self) -> None:
        general = Crop.objects.get(project=self.project, name="Tomate", variety="")
        variety = Crop.objects.get(project=self.project, name="Tomate", variety="Roma")
        index = build_general_crop_index(self.project.id)
        self.assertEqual(
            resolve_crop_field(variety, "botanical_name", index), "Solanum lycopersicum"
        )
        self.assertEqual(resolve_crop_field(variety, "tags", index), ["Fruchtgemüse"])
        self.assertEqual(resolve_crop_field(variety, "germination_days_max", index), 14)
        self.assertEqual(general.germination_temperature_min_c, 10)
        windows = list(CropTimingWindow.objects.filter(crop__project=self.project))
        self.assertEqual({window.unit for window in windows}, {"decade", "iso_week"})
        for window in windows:
            self.assertIsNone(validate_timing_window(TimingWindow.from_model(window)))
        garlic = CropTimingWindow.objects.get(crop__project=self.project, crop__name="Knoblauch")
        self.assertTrue(window_contains(TimingWindow.from_model(garlic), date(2031, 1, 15)))
        plan = (
            PlantingPlan.objects.filter(
                project=self.project,
                season=self.season,
                crop__name="Karotte",
            )
            .select_related("crop")
            .first()
        )
        self.assertIsNotNone(
            check_germination(plan, TimingWindowChecker(self.project.id))["expected_emergence"]
        )

    def test_companions_and_supplier_offers_cover_recent_features(self) -> None:
        relations = CropCompanion.objects.filter(project=self.project)
        self.assertEqual(set(relations.values_list("kind", flat=True)), {"good", "bad"})
        self.assertTrue(relations.filter(companion_crop__isnull=False).exists())
        self.assertTrue(relations.filter(companion_family__isnull=False).exists())
        self.assertTrue(relations.exclude(companion_text="").exists())
        offers = CropSupplierData.objects.filter(project=self.project)
        self.assertEqual(
            set(offers.values_list("seed_status", flat=True)),
            set(CropSupplierData.SeedStatus.values),
        )
        self.assertEqual(
            set(offers.values_list("seed_exemption_status", flat=True)),
            set(CropSupplierData.SeedExemptionStatus.values),
        )
        crop = Crop.objects.get(project=self.project, name="Tomate", variety="Roma")
        self.assertEqual(crop.supplier_data.count(), 2)
        primary = crop.supplier_data.get(supplier_id=crop.selected_seed_demand_supplier_id)
        self.assertEqual(primary.supplier_id, crop.supplier_id)
        self.assertEqual(primary.seed_status, "organic")
        self.assertTrue(primary.packaging_sizes)
        self.assertFalse(offers.exclude(price__isnull=True).exists())
        for offer in crop.supplier_data.all():
            self.assertEqual(offer.package_currency, "EUR")
            self.assertTrue(all(package["price"] for package in offer.packaging_sizes))

    def test_public_demo_keeps_shareable_metadata_without_supplier_details(self) -> None:
        populate_public_demo_library_from_project(self.project, owner=self.user)
        public = PublicCrop.objects.get(source_project=self.project, name="Tomate", variety="")
        self.assertEqual(public.botanical_name, "Solanum lycopersicum")
        self.assertEqual(public.germination_days_max, 14)
        self.assertTrue(public.companions)
        self.assertFalse(
            PublicCrop.objects.filter(source_project=self.project)
            .exclude(seed_packages=[])
            .exists()
        )

    def test_reset_removes_old_tasks_and_rules_but_preserves_other_projects(self) -> None:
        legacy = Task.objects.create(project=self.project, title="Legacy without season")
        unrelated = Project.objects.create(name="Other", slug="other-demo-features")
        other_task = Task.objects.create(project=unrelated, title="Keep this task")
        task_ids = list(Task.objects.filter(project=self.project).values_list("pk", flat=True))
        template_ids = list(
            CropTaskTemplate.objects.filter(project=self.project).values_list("pk", flat=True)
        )
        self.seed()
        self.assertFalse(Task.objects.filter(pk__in=task_ids).exists())
        self.assertFalse(CropTaskTemplate.objects.filter(pk__in=template_ids).exists())
        self.assertFalse(Task.objects.filter(pk=legacy.pk).exists())
        self.assertTrue(Task.objects.filter(pk=other_task.pk).exists())
        self.assertEqual(Task.objects.filter(project=self.project, origin="manual").count(), 10)
        self.assertEqual(CropTaskTemplate.objects.filter(project=self.project).count(), 3)

    def test_failed_feature_seeding_rolls_back_the_entire_reset(self) -> None:
        original = set(Task.objects.filter(project=self.project).values_list("pk", flat=True))
        with patch(
            "farm.services.demo_project.populate_demo_tasks", side_effect=RuntimeError("boom")
        ):
            with self.assertRaises(RuntimeError):
                self.seed()
        self.assertEqual(
            set(Task.objects.filter(project=self.project).values_list("pk", flat=True)), original
        )
        self.assertEqual(CropTaskTemplate.objects.filter(project=self.project).count(), 3)

    def test_pinned_demo_year_keeps_task_dates_stable_across_real_year_changes(self) -> None:
        from farm.services.demo_project import populate_demo_project

        before = Counter(
            Task.objects.filter(project=self.project).values_list(
                "origin",
                "title",
                "due_date",
                "status",
            )
        )
        with patch(
            "farm.services.demo_project.timezone.localdate", return_value=date(2040, 12, 31)
        ):
            populate_demo_project(
                self.project,
                owner=self.user,
                language_code="de",
                current_year=2031,
            )
        self.assertEqual(
            Counter(
                Task.objects.filter(project=self.project).values_list(
                    "origin",
                    "title",
                    "due_date",
                    "status",
                )
            ),
            before,
        )


class DemoProjectServiceTests(TestCase):
    def test_bed_task_examples_cover_all_statuses_in_every_demo_language(self) -> None:
        today = date(2031, 5, 15)
        for language in SUPPORTED_LANGUAGE_CODES:
            with self.subTest(language=language), patch(
                'farm.services.demo_project.timezone.localdate', return_value=today,
            ):
                project = create_or_reset_demo_project(language_code=language).project
                lang = resolve_demo_language(language)
                season = project.seasons.get(start_date__year=today.year)
                tasks = Task.objects.filter(project=project, season=season).exclude(
                    status='cancelled',
                )
                bed_names = DEMO_TEXT[lang]['beds']
                for bed, index, status, offset in (
                    ('salat-1', 6, 'pending', -2), ('tomate-1', 3, 'pending', 2),
                    ('salat-2', 7, 'pending', 10), ('kraeuter', 4, 'pending', None),
                    ('gurke', 2, 'completed', -1),
                ):
                    example = tasks.get(
                        planting_plan__bed__name=bed_names[bed],
                        title=FEATURE_TEXT[lang]['tasks'][index],
                    )
                    self.assertEqual(example.status, status)
                    self.assertEqual(example.field_id, example.planting_plan.bed.field_id)
                    self.assertEqual(example.due_date, None if offset is None
                                     else today + timedelta(days=offset))
                self.assertFalse(tasks.filter(planting_plan__bed__name=bed_names['tomate-2']).exists())
                self.assertFalse(tasks.filter(planting_plan__bed__name=bed_names['gurke'])
                                 .exclude(status='completed').exists())
                self.assertTrue(tasks.filter(
                    planting_plan__isnull=True, field__isnull=False,
                ).exists())
                self.assertEqual(
                    Bed.objects.filter(project=project, name__in=GRAPHIC_DEMO_BEDS[lang]).count(),
                    4,
                )
                self.assertEqual(
                    set(tasks.filter(
                        planting_plan__bed__name=GRAPHIC_DEMO_BEDS[lang][1],
                        origin='manual',
                    ).values_list('title', flat=True)),
                    set(GRAPHIC_DEMO_TASKS[lang]),
                )

    def test_rotation_example_can_be_previewed_in_every_demo_language(self) -> None:
        for language in SUPPORTED_LANGUAGE_CODES:
            with self.subTest(language=language):
                project = create_or_reset_demo_project(language_code=language).project
                lang = resolve_demo_language(language)
                group = project.parcel_rotation_groups.get(name=DEMO_ROTATION_GROUP_NAMES[lang])
                parcels = list(group.members.all())
                self.assertEqual([parcel.field.name for parcel in parcels], [
                    DEMO_TEXT[lang]['fields'][key] for key in ('fruehbeete', 'tunnel')
                ])
                self.assertEqual([len(parcel.bed_order) for parcel in parcels], [3, 3])
                year = demo_current_year()
                source = project.seasons.get(start_date__year=year)
                target = project.seasons.get(start_date__year=year + 1)
                pairs, _, continuing, _ = build_planting_plan_copies(
                    source_season=source, target_season=target,
                )
                report = preview_parcel_rotation(
                    source, target, pairs, preceding=True, requested=True,
                    continuing_count=continuing,
                ).summary
                self.assertTrue(report['enabled'], report)
                self.assertGreater(report['continuing_count'], 0)
                self.assertTrue(any(move['new_area_sqm'] != move['old_area_sqm']
                                    for move in report['moves']))
                self.assertFalse(target.planting_plans.exists())

    def test_bed_defaults_and_path_spacing_examples_exist_in_every_demo_language(self) -> None:
        for language in SUPPORTED_LANGUAGE_CODES:
            with self.subTest(language=language):
                project = create_or_reset_demo_project(language_code=language).project
                project.refresh_from_db()
                self.assertEqual(
                    (project.default_bed_length_m, project.default_bed_width_m), (10, 1.2),
                )
                different_beds = Bed.objects.filter(project=project).exclude(
                    length_m=10, width_m=1.2,
                )
                self.assertTrue(different_beds.exists())

                examples = (
                    ('hofgarten', 'salat-1', 'salat-2', 30, 75),
                    ('hofgarten', 'salat-2', 'kraeuter', 30, 75),
                    ('bachacker', 'karotte-1', 'karotte-2', 45, 100),
                )
                text = DEMO_TEXT[resolve_demo_language(language)]
                root_vegetables = project.fields.get(name=text['fields']['wurzel'])
                self.assertTrue(root_vegetables.notes)
                existing = list(
                    BedLayout.objects.filter(bed__field=root_vegetables).select_related('bed')
                )
                self.assertEqual(len(existing), 3)
                width = root_vegetables.width_m
                length = root_vegetables.length_m
                gap = root_vegetables.location.bed_path_spacing_m
                pixels_per_meter_y = (length * 18 - 44) / length
                occupied_end = max(
                    layout.y / pixels_per_meter_y + layout.bed.length_m for layout in existing
                )
                self.assertGreaterEqual(length - occupied_end - gap, project.default_bed_length_m)
                self.assertGreaterEqual(width, 3 * project.default_bed_width_m + 2 * gap)
                year = demo_current_year()
                early_planting, later_planting = [
                    PlantingPlan.objects.filter(
                        project=project, bed__name=text['beds'][key], planting_date__year=year,
                    ).earliest('planting_date').planting_date
                    for key in ('salat-1', 'salat-2')
                ]
                self.assertLess(early_planting, date(year, 3, 1))
                self.assertGreater(later_planting, date(year, 3, 1))
                for location_key, first, second, bed_gap, parcel_gap in examples:
                    location = project.locations.get(name=text['locations'][location_key][0])
                    self.assertEqual(location.bed_path_spacing_m, bed_gap / 100)
                    self.assertEqual(location.parcel_path_spacing_m, parcel_gap / 100)
                    self.assertTrue(location.snap_to_path_spacing)
                    left, right = FieldLayout.objects.filter(location=location).order_by('x')
                    self.assertAlmostEqual(
                        (right.x - left.x) / 18 - left.field.width_m, parcel_gap / 100,
                    )
                    left_bed = BedLayout.objects.get(
                        location=location, bed__name=text['beds'][first],
                    )
                    right_bed = BedLayout.objects.get(
                        location=location, bed__name=text['beds'][second],
                    )
                    pixels_per_meter = (left.field.width_m * 18 - 20) / left.field.width_m
                    self.assertAlmostEqual(
                        (right_bed.x - left_bed.x) / pixels_per_meter - left_bed.bed.width_m,
                        bed_gap / 100,
                    )

    def test_demo_project_lists_bought_in_young_plants(self) -> None:
        result = create_or_reset_demo_project()
        season = Season.objects.get(
            project=result.project, start_date__year=demo_current_year(),
        )

        rows = build_young_plant_demand_rows(
            project=result.project, language_code='de', season_id=season.id,
        )

        plans_by_crop: Counter[str] = Counter()
        for row in rows:
            plans_by_crop[row['crop_name']] += row['plan_count']
        # Both broccoli beds share a row when 20 and 22 April fall in one ISO week.
        self.assertEqual(plans_by_crop, Counter({'Brokkoli': 2, 'Tomate': 1, 'Apfel': 2}))
        self.assertEqual(next(row['plant_count'] for row in rows if row['crop_name'] == 'Apfel'), 4)
        self.assertTrue(all(row['plant_count'] for row in rows))

    def test_demo_project_shows_a_computed_seed_demand_for_every_sown_crop(self) -> None:
        """The seed demand demonstrates real numbers, not a page of "not calculable".

        Varieties count with the seed rate they inherit from their Kultur.
        Potatoes (tubers) and strawberries (planted) deliberately have no seed
        rate; field crops without a supplier show the "assign a supplier" state.
        """
        result = create_or_reset_demo_project()
        season = Season.objects.get(
            project=result.project, start_date__year=demo_current_year(),
        )

        rows = build_seed_demand_rows(
            project=result.project, selected_supplier_by_crop={},
            language_code='de', season_id=season.id,
        )

        not_calculable = {
            row['crop_name'] for row in rows if row['required_amount_value'] is None
        }
        self.assertEqual(not_calculable, {'Erdbeere', 'Kartoffel'})
        without_supplier = {row['crop_name'] for row in rows if not row['supplier_options']}
        self.assertTrue({'Buschbohne', 'Lauch', 'Zuckermais'} <= without_supplier)
        with_packages = [row for row in rows if row['package_suggestion']]
        self.assertGreaterEqual(len(with_packages), 3)

    def test_demo_plots_lie_inside_their_fixed_location_boundary(self) -> None:
        # Canvas units per metre of the graphical view (FIELD_WORLD_PX_PER_METER).
        px_per_m = 18
        result = create_or_reset_demo_project()

        for location in Location.objects.filter(project=result.project):
            self.assertIsNotNone(location.boundary_x)
            self.assertIsNotNone(location.boundary_y)
            right = location.boundary_x + location.width_m * px_per_m
            bottom = location.boundary_y + location.length_m * px_per_m
            for layout in FieldLayout.objects.filter(location=location).select_related('field'):
                with self.subTest(location=location.name, field=layout.field.name):
                    self.assertGreaterEqual(layout.x, location.boundary_x)
                    self.assertGreaterEqual(layout.y, location.boundary_y)
                    self.assertLessEqual(layout.x + layout.field.width_m * px_per_m, right)
                    self.assertLessEqual(layout.y + layout.field.length_m * px_per_m, bottom)

    def test_create_or_reset_demo_project_replaces_project_data(self) -> None:
        result = create_or_reset_demo_project()

        self.assertEqual(result.project.slug, DEMO_PROJECT_SLUG)
        self.assertTrue(ProjectMembership.objects.filter(user=result.user, project=result.project, role='admin').exists())
        self.assertEqual(Location.objects.filter(project=result.project).count(), 3)
        # Every demo location is sized, with room for its plots and paths (#1190).
        for location in Location.objects.filter(project=result.project).prefetch_related('fields'):
            self.assertIsNotNone(location.area_sqm)
            self.assertGreater(
                location.area_sqm,
                sum(field.length_m * field.width_m for field in location.fields.all()),
            )
        self.assertEqual(Bed.objects.filter(project=result.project).count(), 26)
        self.assertEqual(Crop.objects.filter(project=result.project).count(), 34)
        self.assertEqual(PlantingPlan.objects.filter(project=result.project).count(), 77)
        self.assertEqual(Supplier.objects.filter(project=result.project).count(), 3)
        self.assertEqual(FieldLayout.objects.filter(project=result.project).count(), 6)
        self.assertEqual(BedLayout.objects.filter(project=result.project).count(), 26)
        linked_crops = Crop.objects.filter(project=result.project, crop_species__isnull=False)
        # The four lettuces stay unlinked: the starter data has no species of their own.
        self.assertEqual(linked_crops.exclude(variety='Topaz').count(), 29)
        self.assertTrue(Crop.objects.filter(project=result.project, name='Tomate', variety='').exists())
        self.assertTrue(Crop.objects.filter(project=result.project, name='Tomate', variety='Moneymaker', harvest_duration_days=65).exists())
        self.assertTrue(Crop.objects.filter(project=result.project, name='Tomate', variety='San Marzano', row_spacing_m=0.90).exists())
        self.assertTrue(Crop.objects.filter(project=result.project, name='Gurke', variety='').exists())
        self.assertTrue(Crop.objects.filter(project=result.project, name='Gurke', variety='Arola', cultivation_types=['pre_cultivation']).exists())
        lettuces = Crop.objects.filter(
            project=result.project, name__in=['Kopfsalat', 'Pflücksalat'],
        )
        self.assertEqual(
            sorted(lettuces.values_list('name', 'variety', 'thousand_kernel_weight_g')),
            [
                ('Kopfsalat', '', None),
                ('Kopfsalat', 'Maikönig', None),
                ('Pflücksalat', '', None),
                ('Pflücksalat', 'Lollo Bionda', Decimal('1.10')),
            ],
        )
        self.assertFalse(Crop.objects.filter(project=result.project, name='Salat').exists())
        self.assertTrue(
            Crop.objects.filter(
                project=result.project,
                name='Karotte',
                selected_seed_demand_supplier__isnull=False,
                supplier_data__packaging_sizes__0__size_unit='g',
            ).exists()
        )

        Location.objects.create(name='Temporary Location', project=result.project)
        second_result = create_or_reset_demo_project()

        self.assertEqual(second_result.project.id, result.project.id)
        self.assertFalse(Location.objects.filter(project=result.project, name='Temporary Location').exists())
        self.assertEqual(Location.objects.filter(project=result.project).count(), 3)

    def test_reset_wipes_stale_history_so_point_in_time_restore_stays_consistent(self) -> None:
        from farm.models import BatchOperation, EntityRevision

        result = create_or_reset_demo_project()
        project = result.project
        stale_revision_ids = set(
            EntityRevision.objects.filter(project=project).values_list('id', flat=True)
        )
        self.assertTrue(stale_revision_ids)
        stale_batch = BatchOperation.objects.create(
            project=project, operation_type=BatchOperation.TYPE_SEASON_DELETE,
        )

        create_or_reset_demo_project()

        # The reset hard-deletes every row; keeping their "created" revisions
        # would let a restore recreate rows that no longer exist. The
        # repopulation writes fresh revisions, but none of the old ones survive.
        self.assertFalse(
            EntityRevision.objects.filter(id__in=stale_revision_ids).exists()
        )
        self.assertFalse(BatchOperation.objects.filter(id=stale_batch.id).exists())

    def test_demo_project_has_multiple_seasons(self) -> None:
        # The record counts below hold once the whole demo year has happened.
        with _clock_at(date(2031, 12, 31)):
            result = create_or_reset_demo_project()
        current_year = 2031

        seasons = Season.objects.filter(project=result.project).order_by('start_date')
        self.assertEqual(
            list(seasons.values_list('start_date__year', 'end_date__year')),
            [(year, year) for year in range(current_year - 3, current_year + 2)],
        )
        self.assertFalse(PlantingPlan.objects.filter(project=result.project, season__isnull=True).exists())

        plans = PlantingPlan.objects.filter(project=result.project)
        graphic_plans = plans.filter(bed__name__in=GRAPHIC_DEMO_BEDS['de'])
        other_plans = plans.exclude(pk__in=graphic_plans)
        self.assertEqual(
            [other_plans.filter(season=season).count() for season in seasons], [1, 21, 25, 25, 0],
        )
        self.assertEqual(graphic_plans.count(), 5)
        for plan in graphic_plans.select_related('season'):
            self.assertLessEqual(plan.season.start_date, plan.planting_date)
            self.assertGreaterEqual(plan.season.end_date, plan.planting_date)
        perennial = PlantingPlan.objects.get(
            project=result.project, crop__life_cycle='perennial', planning_type='perennial',
            bed__isnull=False,
        )
        self.assertEqual(perennial.crop.standing_time_years, 6)
        self.assertEqual(perennial.season.start_date.year, current_year - 2)
        self.assertEqual(perennial.clearing_date, date(current_year + 4, 3, 12))
        self.assertLess(perennial.harvest_end_date, date(current_year, 1, 1))
        harvests = HarvestRecord.objects.filter(project=result.project)
        self.assertEqual(harvests.count(), 13)
        self.assertEqual(harvests.filter(date__year=current_year).count(), 8)
        potato_harvests = harvests.filter(crop__name='Kartoffel')
        self.assertEqual(potato_harvests.filter(date__year=current_year).count(), 2)
        self.assertEqual(potato_harvests.filter(date__year=current_year - 2).count(), 2)
        rhubarb_harvest = harvests.get(allocations__planting_plan=perennial)
        self.assertEqual(rhubarb_harvest.quantity, Decimal('3.5'))
        self.assertTrue(harvests.filter(unit='piece', grams_per_unit=110).exists())
        self.assertTrue(harvests.filter(allocations__isnull=True).exists())
        losses = result.project.crop_losses.all()
        self.assertEqual(losses.count(), 5)
        self.assertEqual(losses.filter(date__year=current_year).count(), 4)
        self.assertEqual(
            set(losses.values_list('extent_unit', flat=True)), {'', 'percent', 'plants', 'sqm'},
        )
        self.assertEqual(losses.filter(loss_type='total', extent_value__isnull=True).count(), 1)
        self.assertEqual(
            losses.filter(planting_plan__season__start_date__year=current_year - 1).count(), 2,
        )
        copied = PlantingPlan.objects.get(project=result.project, copied_from_plan_id__isnull=False)
        source = PlantingPlan.objects.get(pk=copied.copied_from_plan_id)
        self.assertEqual(source.season.start_date.year, current_year - 1)
        self.assertNotEqual(copied.bed_id, source.bed_id)
        self.assertTrue(
            all(getattr(copied, field) is None for field in PlantingPlan.ACTUAL_DATE_FIELDS)
        )
        self.assertEqual(copied.harvest_allocations.count(), 0)
        self.assertEqual(copied.crop_losses.count(), 0)
        self.assertEqual(source.harvest_allocations.count(), 3)
        self.assertEqual(source.crop_losses.count(), 1)

    def test_demo_seasons_follow_the_current_date(self) -> None:
        with _clock_at(date(2031, 12, 31)):
            result = create_or_reset_demo_project()

        self.assertEqual(
            sorted(Season.objects.filter(project=result.project).values_list('start_date__year', flat=True)),
            [2028, 2029, 2030, 2031, 2032],
        )
        plans = PlantingPlan.objects.filter(project=result.project)
        self.assertTrue(plans.filter(
            planting_date=date(2031, 3, 12), actual_sowing_date=date(2031, 3, 12),
        ).exists())
        self.assertTrue(plans.filter(
            planting_date=date(2031, 5, 18), actual_transplanting_date=date(2031, 5, 21),
        ).exists())
        self.assertTrue(plans.filter(
            planting_date=date(2030, 3, 15), actual_sowing_date=date(2030, 3, 17),
        ).exists())
        self.assertTrue(plans.filter(
            planting_date=date(2030, 4, 28), actual_transplanting_date=date(2030, 5, 2),
            actual_harvest_start_date=date(2030, 7, 10), recorded_harvest_end_date__isnull=True,
        ).exists())

    def _assert_no_future_actuals(self, project: Project, today: date) -> None:
        plans = PlantingPlan.objects.filter(project=project)
        for field in PlantingPlan.ACTUAL_DATE_FIELDS:
            self.assertFalse(plans.filter(**{f'{field}__gt': today}).exists(), field)
        self.assertFalse(plans.exclude(harvest_occurrence_actuals={}).exists())
        self.assertFalse(HarvestRecord.objects.filter(project=project, date__gt=today).exists())
        self.assertFalse(project.crop_losses.filter(date__gt=today).exists())
        self.assertFalse(plans.filter(
            recorded_harvest_end_date__isnull=False, actual_harvest_start_date__isnull=True,
        ).exists())
        # At least one plan shows the whole story from sowing to harvest.
        self.assertTrue(plans.filter(
            actual_propagation_start_date__isnull=False,
            actual_transplanting_date__isnull=False,
            actual_harvest_start_date__isnull=False,
        ).exists())
        self.assertTrue(HarvestRecord.objects.filter(
            project=project, allocations__isnull=False,
        ).exists())

    def test_demo_created_in_january_records_nothing_in_the_future(self) -> None:
        today = date(2031, 1, 10)
        with _clock_at(today):
            result = create_or_reset_demo_project()

        self._assert_no_future_actuals(result.project, today)

    def test_demo_records_nothing_in_the_future_on_any_date(self) -> None:
        for today in (
            date(2031, 1, 1), date(2031, 3, 12), date(2031, 7, 31),
            date(2031, 12, 31), date(2032, 2, 29),
            # The day before a recorded planting and before a recorded harvest.
            date(2031, 5, 20), date(2031, 7, 25),
        ):
            with self.subTest(today=today):
                with _clock_at(today):
                    result = create_or_reset_demo_project()
                self._assert_no_future_actuals(result.project, today)

    def test_demo_keeps_the_past_dates_of_a_crop_that_is_not_yet_harvested(self) -> None:
        with _clock_at(date(2031, 5, 25)):
            result = create_or_reset_demo_project()

        zucchini = PlantingPlan.objects.get(
            project=result.project, planting_date=date(2031, 5, 18), bed__name='Zucchini',
        )
        self.assertEqual(
            (zucchini.actual_propagation_start_date, zucchini.actual_transplanting_date),
            (date(2031, 4, 26), date(2031, 5, 21)),
        )
        self.assertIsNone(zucchini.actual_harvest_start_date)
        self.assertIsNone(zucchini.recorded_harvest_end_date)

    def test_demo_widens_one_bed_and_retires_another_in_every_language(self) -> None:
        """Same IDs across seasons (#1634): 10 then 15 m², and a retired bed, plans intact."""
        year = demo_current_year()
        for language in SUPPORTED_LANGUAGE_CODES:
            widened_name, retired_name = GEOMETRY_DEMO_BEDS[resolve_demo_language(language)]
            with self.subTest(language=language):
                project = create_or_reset_demo_project(language_code=language).project
                widened = Bed.objects.get(project=project, name=widened_name)
                retired = Bed.objects.get(project=project, name=retired_name)
                seasons = {
                    season.start_date.year: season
                    for season in Season.objects.filter(project=project)
                }
                resolve = partial(resolve_geometry, project, beds=[widened.pk, retired.pk])
                earlier = resolve(seasons[year - 1].start_date)
                current = resolve(seasons[year].start_date)
                following = resolve(seasons[year + 1].start_date)
                self.assertEqual(earlier.get('bed', widened.pk).area_sqm, Decimal('10.0'))
                self.assertEqual(current.get('bed', widened.pk).area_sqm, Decimal('15.0'))
                self.assertEqual(widened.area_sqm, Decimal('15.0'))
                self.assertEqual(
                    PlantingPlan.objects.get(bed=widened, season=seasons[year - 1]).area_usage_sqm,
                    Decimal('8'),
                )
                self.assertEqual(current.get('bed', retired.pk).status, 'active')
                self.assertEqual(following.get('bed', retired.pk).status, 'retired')
                self.assertTrue(PlantingPlan.objects.filter(
                    bed=retired, season=seasons[year - 1],
                ).exists())
                # Previous-season plans only, each with its cultivation type, so
                # the current season's demo stories are unchanged.
                geometry_plans = PlantingPlan.objects.filter(bed__in=[widened, retired])
                self.assertEqual(
                    set(geometry_plans.values_list('season', flat=True)), {seasons[year - 1].pk},
                )
                self.assertFalse(geometry_plans.filter(cultivation_type='').exists())
                self.assertTrue(widened.notes and retired.notes)

    def test_every_demo_plan_on_a_bed_finds_its_recorded_width(self) -> None:
        """Demo beds exist from the earliest demo season on, so bed metres show (#3228)."""
        project = create_or_reset_demo_project().project
        widths = BedWidthIndex(project.pk)
        plans = PlantingPlan.objects.filter(project=project, bed__isnull=False)
        bed_plans = plans.exclude(PlantingPlan.individual_placements()).select_related('bed')

        unknown = [
            (plan.bed.name, plan.planting_date)
            for plan in bed_plans
            if widths.width(plan.bed_id, plan.planting_date) is None
        ]

        self.assertEqual(unknown, [])
        self.assertTrue(plans.filter(planting_date__year=demo_current_year() - 3).exists())

    def test_long_running_beds_have_planting_history(self) -> None:
        result = create_or_reset_demo_project()
        current_year = demo_current_year()

        beds = Bed.objects.filter(project=result.project).exclude(
            name__in=[*GRAPHIC_DEMO_BEDS['de'], *GEOMETRY_DEMO_BEDS['de']],
        )
        for bed in beds:
            history_years = set(
                PlantingPlan.objects.filter(bed=bed, planting_date__year__lt=current_year)
                .values_list('planting_date__year', flat=True)
            )
            if bed.name == 'Karotten 2':
                self.assertEqual(history_years, set(), bed.name)
                self.assertTrue(bed.notes)
            else:
                self.assertIn(current_year - 1, history_years, bed.name)
                self.assertIn(current_year - 2, history_years, bed.name)

    def test_graphic_demo_has_relative_phases_and_open_work(self) -> None:
        today = date(2032, 1, 5)
        with (
            patch('farm.services.demo_project.demo_current_year', return_value=today.year),
            patch('farm.services.demo_project.timezone.localdate', return_value=today),
        ):
            result = create_or_reset_demo_project()
        growth, harvest, mixed, free = GRAPHIC_DEMO_BEDS['de']
        plans = PlantingPlan.objects.filter(project=result.project)
        growing = plans.get(bed__name=growth)
        self.assertLess(growing.planting_date, today)
        self.assertGreater(growing.harvest_date, today)
        self.assertEqual(growing.season.start_date.year, 2031)
        harvesting = plans.get(bed__name=harvest)
        self.assertLessEqual(harvesting.harvest_date, today)
        self.assertGreaterEqual(harvesting.harvest_end_date, today)
        sequence = plans.filter(bed__name=mixed)
        self.assertEqual(sequence.count(), 3)
        concurrent = sequence.filter(planting_date__lte=today, harvest_end_date__gte=today)
        self.assertEqual(concurrent.count(), 2)
        self.assertFalse(plans.filter(bed__name=free).exists())
        work = Task.objects.filter(
            project=result.project, season__start_date__year=today.year,
            planting_plan__bed__name=harvest,
        )
        self.assertTrue(work.filter(status='pending').exists())
        self.assertTrue(work.filter(status='completed').exists())
        active_season = Season.objects.get(project=result.project, start_date__year=today.year)
        client = APIClient()
        client.force_authenticate(user=result.user)
        response = client.get(
            '/api/planting-plans/', {'location': growing.bed.field.location_id},
            HTTP_X_PROJECT_ID=str(result.project.pk), HTTP_X_SEASON_ID=str(active_season.pk),
        )
        self.assertEqual(response.status_code, 200)
        visible = {row['id']: row for row in response.data['results']}
        self.assertTrue(visible[growing.pk]['carried_over'])
        self.assertEqual(visible[growing.pk]['bed'], growing.bed_id)
        self.assertEqual(
            visible[harvesting.pk]['occupancy_end_date'], harvesting.harvest_end_date.isoformat(),
        )
        self.assertNotIn(None, {row['bed'] for row in visible.values()})

    def test_same_bed_neighbours_show_bad_and_good_findings_in_every_language(self) -> None:
        """#1189: the planning check has a bad and a good pair to show in every demo."""
        current = demo_current_year()
        for language in SUPPORTED_LANGUAGE_CODES:
            with self.subTest(language=language):
                result = create_or_reset_demo_project(language_code=language)
                companions = CompanionService(result.project.id)
                rotation = RotationService(result.project.id, language_code=language)
                plans = PlantingPlan.objects.filter(
                    project=result.project, planting_date__year__gte=current - 1,
                ).select_related('crop', 'bed')
                findings = {plan: companions.check_plan(plan) for plan in plans}
                kinds = Counter(finding.kind for found in findings.values() for finding in found)
                self.assertGreaterEqual(kinds['bad'], 2)
                self.assertGreaterEqual(kinds['good'], 2)
                # Garlic overwintering beside the bush beans (bad) and carrots
                # beside the leek (good): both added plans fit the rotation.
                added = [
                    plan for plan, found in findings.items()
                    if found and plan.planting_date in {
                        date(current - 1, 10, 14), date(current, 6, 20),
                    }
                ]
                self.assertEqual(len(added), 2)
                for plan in added:
                    self.assertEqual(rotation.check_plan(plan).status, STATUS_OK, plan)

    def test_rotation_statuses_do_not_depend_on_the_demo_language(self) -> None:
        statuses = {}
        for language in SUPPORTED_LANGUAGE_CODES:
            result = create_or_reset_demo_project(language_code=language)
            service = RotationService(result.project.id, language_code=language)
            plans = PlantingPlan.objects.filter(
                project=result.project, planting_date__year=demo_current_year(),
            ).select_related('crop', 'bed')
            statuses[language] = Counter(service.check_plan(plan).status for plan in plans)

        for language in SUPPORTED_LANGUAGE_CODES:
            self.assertEqual(statuses['de'], statuses[language])
        self.assertEqual(
            set(statuses['de']), {STATUS_OK, STATUS_CONFLICT, STATUS_ACCEPTED, STATUS_HINT, STATUS_INFO},
        )

    def test_demo_project_layout_places_beds_inside_their_fields(self) -> None:
        result = create_or_reset_demo_project()

        expected_field_positions = {
            'Fr\u00fchbeete Nord': (40, 40),
            'Folientunnel S\u00fcd': (188.5, 40),
            'Wurzelgem\u00fcse': (40, 40),
            'Kohlquartier': (166, 40),
            'Schlag Nord': (40, 40),
            'Schlag S\u00fcd': (240, 40),
        }
        expected_positions = {
            'Salat 1': (12, 12),
            'Salat 2': (28.1, 12),
            'Kr\u00e4uter & Mangold': (44.2, 12),
            'Tomatenreihe 1': (14, 18),
            'Tomatenreihe 2': (54, 18),
            'Gurkenreihe': (94, 18),
            'Karotten 1': (8, 20),
            'Karotten 2': (25.6, 20),
            'Rote Bete': (68, 20),
            'Kohlrabi': (8, 24),
            'Zucchini': (36, 24),
            'Gr\u00fcnd\u00fcngung Reserve': (64, 24),
            'Kartoffeln 1': (8, 24),
            'Kartoffeln 2': (36, 24),
            'Brokkoli': (64, 24),
            'Kohlbeet': (92, 24),
            'Bohnen': (8, 24),
            'Knoblauch & Lauch': (36, 24),
            'Zuckermais': (64, 24),
            'K\u00fcrbisbeet': (92, 24),
            'Wachstumsbeet': (8, 432),
            'Erntebeet': (36, 432),
            'Misch- und Folgebeet': (64, 432),
            'Freies Beispielbeet': (92, 432),
            'Erweitertes Beet': (8, 432),
            'Entferntes Beet': (44, 432),
        }

        layouts_by_name = {
            layout.bed.name: (layout.x, layout.y)
            for layout in BedLayout.objects.filter(project=result.project).select_related('bed')
        }
        field_layouts_by_name = {
            layout.field.name: (layout.x, layout.y)
            for layout in FieldLayout.objects.filter(project=result.project).select_related('field')
        }

        self.assertEqual(field_layouts_by_name, expected_field_positions)
        self.assertEqual(layouts_by_name, expected_positions)

    def test_demo_seed_rates_pass_the_unit_constraints(self) -> None:
        # The crop API rejects e.g. 1.2 seeds per plant, so a demo crop carrying
        # one could not be saved again without the user touching the seed rate.
        result = create_or_reset_demo_project()

        violations = []
        for crop in Crop.objects.filter(project=result.project):
            rates = [
                (crop.seed_rate_value, crop.seed_rate_unit),
                (crop.seed_rate_direct_value, crop.seed_rate_direct_unit),
                (crop.seed_rate_pre_cultivation_value, crop.seed_rate_pre_cultivation_unit),
                *(
                    (entry.get('value'), entry.get('unit'))
                    for entry in (crop.seed_rate_by_cultivation or {}).values()
                ),
            ]
            violations.extend(
                (crop.name, crop.variety, value, unit)
                for value, unit in rates
                if value is not None and seed_rate_value_constraint_error(value, unit)
            )

        self.assertEqual(violations, [])

    def test_management_command_seeds_requested_demo_project(self) -> None:
        call_command(
            'seed_demo_project',
            project_slug='command-demo',
            user_email='command-demo@example.local',
            username='command-demo-user',
            password='CommandDemoPass123!',
        )

        project = Project.objects.get(slug='command-demo')
        user = User.objects.get(email='command-demo@example.local')
        self.assertEqual(project.name, 'Solawi Sonnenacker')
        self.assertTrue(ProjectMembership.objects.filter(project=project, user=user, role='admin').exists())
        self.assertEqual(PlantingPlan.objects.filter(project=project).count(), 77)
        public_entries = PublicCrop.objects.filter(source_project=project, seed_packages=[])
        self.assertEqual(public_entries.count(), 34)
        self.assertTrue(PublicCrop.objects.filter(source_project=project, name='Tomate', variety='Roma', row_spacing_m=0.70).exists())
        self.assertTrue(PublicCrop.objects.filter(source_project=project, name='Tomate', variety='Moneymaker', row_spacing_m__isnull=True).exists())
        self.assertTrue(PublicCrop.objects.filter(source_project=project, name='Gurke', variety='Arola', cultivation_types=['pre_cultivation']).exists())

    def test_create_personal_demo_project_creates_owned_editable_project(self) -> None:
        user = User.objects.create_user(username='owner', email='owner@example.com', password='pass12345', is_active=True)

        result = create_personal_demo_project(user=user)

        self.assertTrue(result.created_project)
        self.assertEqual(result.project.name, DEMO_PROJECT_NAME)
        self.assertEqual(result.project.description, DEMO_PROJECT_DESCRIPTION)
        self.assertTrue(ProjectMembership.objects.filter(user=user, project=result.project, role='admin').exists())
        settings_obj = UserProjectSettings.objects.get(user=user)
        self.assertEqual(settings_obj.default_project_id, result.project.id)
        self.assertEqual(settings_obj.last_project_id, result.project.id)
        self.assertEqual(Location.objects.filter(project=result.project).count(), 3)
        self.assertEqual(Bed.objects.filter(project=result.project).count(), 26)
        self.assertEqual(Crop.objects.filter(project=result.project).count(), 34)
        self.assertEqual(PlantingPlan.objects.filter(project=result.project).count(), 77)

    def test_seeding_marks_when_it_finished_after_its_own_revisions(self) -> None:
        """The dashboard tells seed revisions from user changes by this marker."""
        from farm.models import EntityRevision

        user = User.objects.create_user(
            username='seeded', email='seeded@example.com', password='pass12345', is_active=True,
        )

        project = create_personal_demo_project(user=user).project

        project.refresh_from_db()
        self.assertIsNotNone(project.demo_seeded_at)
        self.assertTrue(EntityRevision.objects.filter(project=project).exists())
        self.assertFalse(
            EntityRevision.objects.filter(
                project=project, created_at__gt=project.demo_seeded_at,
            ).exists()
        )

    def test_create_personal_demo_project_can_create_english_template(self) -> None:
        user = User.objects.create_user(username='english', email='english@example.com', password='pass12345', is_active=True)

        result = create_personal_demo_project(user=user, language_code='en')

        self.assertTrue(result.created_project)
        self.assertEqual(result.project.name, DEMO_PROJECT_NAME_EN)
        self.assertTrue(Location.objects.filter(project=result.project, name='Farm Garden').exists())
        self.assertTrue(Bed.objects.filter(project=result.project, name='Tomato Row 1').exists())
        self.assertTrue(Crop.objects.filter(project=result.project, name='Carrot', crop_family_id='Apiaceae').exists())
        self.assertTrue(PlantingPlan.objects.filter(project=result.project, notes='Early succession for the first CSA box.').exists())
        self.assertFalse(Crop.objects.filter(project=result.project, name='Karotte').exists())
        self.assertTrue(Task.objects.filter(
            project=result.project, title='Check irrigation',
        ).exists())
        self.assertTrue(CropTaskTemplate.objects.filter(
            project=result.project, title='Tie up tomatoes',
        ).exists())

    def test_french_and_spanish_content_preserves_planning_facts_and_user_edits(self) -> None:
        snapshots = []
        for language, location, bed_name, carrot, irrigation, tying in (
            ('fr', 'Jardin de la ferme', 'Carottes 1', 'Carotte',
             "Contrôler l'irrigation", 'Attacher les tomates'),
            ('es', 'Huerto de la finca', 'Zanahorias 1', 'Zanahoria',
             'Revisar el riego', 'Entutorar los tomates'),
        ):
            with self.subTest(language=language), patch(
                'farm.services.demo_project.timezone.localdate', return_value=date(2031, 5, 15),
            ), patch('farm.services.demo_project.demo_current_year', return_value=2031):
                user = User.objects.create_user(username=language)
                result = create_personal_demo_project(user=user, language_code=language)
                project = result.project
                self.assertTrue(Location.objects.filter(project=project, name=location).exists())
                self.assertTrue(Bed.objects.filter(project=project, name=bed_name).exists())
                self.assertTrue(Crop.objects.filter(
                    project=project, name=carrot, variety='Nantaise 2',
                ).exists())
                self.assertTrue(Task.objects.filter(project=project, title=irrigation).exists())
                self.assertTrue(CropTaskTemplate.objects.filter(
                    project=project, title=tying,
                ).exists())
                text = DEMO_TEXT[language]
                feature = FEATURE_TEXT[language]
                self.assertEqual(set(Location.objects.filter(project=project).values_list(
                    'description', flat=True,
                )), {row[1] for row in text['locations'].values()})
                self.assertEqual(set(PlantingPlan.objects.filter(project=project).exclude(
                    notes='',
                ).values_list('notes', flat=True)), {
                    text['plan_notes']['salat_frueh'], text['plan_notes']['salat_herbst'],
                    f"{text['plan_notes']['tomate']} {text['plan_notes']['tomate_akzeptiert']}",
                })
                self.assertTrue(Bed.objects.filter(
                    project=project, notes=text['bed_notes']['karotte-2'],
                ).exists())
                self.assertEqual(set(CropCompanion.objects.filter(project=project).values_list(
                    'note', flat=True,
                )), {feature['companion_note']})
                for relation in CropCompanion.objects.filter(project=project):
                    self.assertEqual(relation.notes, {language: feature['companion_note']})
                self.assertTrue(Crop.objects.filter(
                    project=project, germination_pretreatment=feature['pretreatment'],
                ).exists())
                crops = list(Crop.objects.filter(project=project).order_by('pk'))
                beds = list(Bed.objects.filter(project=project).order_by('pk'))
                crop_index = {crop.pk: index for index, crop in enumerate(crops)}
                bed_index = {bed.pk: index for index, bed in enumerate(beds)}
                parcels = list(Field.objects.filter(project=project).order_by('pk'))
                parcel_index = {parcel.pk: index for index, parcel in enumerate(parcels)}
                plans = list(PlantingPlan.objects.filter(project=project).order_by('pk'))
                snapshots.append((
                    [(crop.crop_species_id, crop.crop_family_id, crop.cultivation_types,
                      crop.growth_duration_days, crop.expected_yield, crop.rotation_break_years)
                     for crop in crops],
                    [(bed.area_sqm, bed.length_m, bed.width_m) for bed in beds],
                    [(crop_index[plan.crop_id], bed_index.get(plan.bed_id),
                      parcel_index.get(plan.parcel_id), plan.planting_date,
                      plan.estimated_canopy_diameter_m,
                      tuple((stem['x_m'], stem['y_m']) for stem in plan.individual_positions),
                      plan.area_usage_sqm, plan.quantity, plan.cultivation_type,
                      plan.rotation_conflict_accepted,
                      tuple(getattr(plan, key) for key in sorted(PlantingPlan.ACTUAL_DATE_FIELDS)))
                     for plan in plans],
                    Counter(Task.objects.filter(project=project).values_list(
                        'origin', 'status', 'due_date', 'due_date_overridden',
                    )),
                ))
                edited = Task.objects.get(project=project, title=irrigation)
                edited.title = 'My edited task'
                edited.save(update_fields=['title'])
                repeated = create_personal_demo_project(user=user, language_code=language)
                self.assertEqual(repeated.project.pk, project.pk)
                edited.refresh_from_db()
                self.assertEqual(edited.title, 'My edited task')
        self.assertEqual(snapshots[0], snapshots[1])

    def test_management_command_accepts_french_and_spanish(self) -> None:
        for language in ('fr', 'es'):
            with self.subTest(language=language):
                call_command('seed_demo_project', language=language, skip_public_library=True)
                project = Project.objects.get(slug=DEMO_PROJECT_SLUG)
                self.assertEqual(project.name, get_demo_project_name(language))
                self.assertTrue(Task.objects.filter(
                    project=project, title=FEATURE_TEXT[language]['tasks'][0],
                ).exists())

    def test_create_personal_demo_project_is_idempotent_for_same_user(self) -> None:
        user = User.objects.create_user(username='repeat', email='repeat@example.com', password='pass12345', is_active=True)

        first = create_personal_demo_project(user=user)
        UserProjectSettings.objects.filter(user=user).update(
            task_drag_hint_done=True, table_edit_hint_done=True,
        )
        edited_task = Task.objects.filter(project=first.project, origin='manual').first()
        edited_task.title = 'Keep my edited task'
        edited_task.save(update_fields=['title'])
        second = create_personal_demo_project(user=user)

        self.assertEqual(second.project.id, first.project.id)
        self.assertFalse(second.created_project)
        self.assertEqual(Project.objects.filter(memberships__user=user, name=DEMO_PROJECT_NAME).count(), 1)
        self.assertEqual(Location.objects.filter(project=first.project).count(), 3)
        edited_task.refresh_from_db()
        self.assertEqual(edited_task.title, 'Keep my edited task')
        settings_obj = UserProjectSettings.objects.get(user=user)
        self.assertTrue(settings_obj.task_drag_hint_done)
        self.assertTrue(settings_obj.table_edit_hint_done)

    def test_two_users_receive_separate_demo_projects_and_data(self) -> None:
        first_user = User.objects.create_user(username='first', email='first@example.com', password='pass12345', is_active=True)
        second_user = User.objects.create_user(username='second', email='second@example.com', password='pass12345', is_active=True)

        first = create_personal_demo_project(user=first_user)
        second = create_personal_demo_project(user=second_user)

        self.assertNotEqual(first.project.id, second.project.id)
        self.assertTrue(ProjectMembership.objects.filter(user=first_user, project=first.project, role='admin').exists())
        self.assertTrue(ProjectMembership.objects.filter(user=second_user, project=second.project, role='admin').exists())
        self.assertFalse(ProjectMembership.objects.filter(user=first_user, project=second.project).exists())
        self.assertEqual(Location.objects.filter(project=first.project).count(), 3)
        self.assertEqual(Location.objects.filter(project=second.project).count(), 3)

    def test_one_user_can_create_demo_projects_in_both_languages(self) -> None:
        user = User.objects.create_user(username='both', email='both@example.com', password='pass12345', is_active=True)

        german = create_personal_demo_project(user=user, language_code='de')
        english = create_personal_demo_project(user=user, language_code='en')
        repeated_english = create_personal_demo_project(user=user, language_code='en')

        self.assertNotEqual(german.project.id, english.project.id)
        self.assertEqual(english.project.id, repeated_english.project.id)
        self.assertEqual(Project.objects.filter(memberships__user=user).count(), 2)

    def test_personal_demo_project_creation_rolls_back_on_populate_error(self) -> None:
        user = User.objects.create_user(username='broken', email='broken@example.com', password='pass12345', is_active=True)

        with patch('farm.services.demo_project.populate_demo_project', side_effect=RuntimeError('boom')):
            with self.assertRaises(RuntimeError):
                create_personal_demo_project(user=user)

        self.assertFalse(Project.objects.filter(memberships__user=user, name=DEMO_PROJECT_NAME).exists())
        self.assertFalse(UserProjectSettings.objects.filter(user=user).exists())


class DemoRequestLanguageTests(TestCase):
    """The demo templates fall back to German where the rest of the API falls
    back to English; everything ahead of that last step is shared."""

    def setUp(self) -> None:
        self.factory = RequestFactory()

    def test_falls_back_to_german_where_the_api_falls_back_to_english(self) -> None:
        request = self.factory.get('/', HTTP_ACCEPT_LANGUAGE='ja')

        self.assertEqual(resolve_demo_request_language(request), 'de')
        self.assertEqual(resolve_request_language(request), 'en')

    def test_every_ui_language_has_a_complete_demo(self) -> None:
        for language in SUPPORTED_LANGUAGE_CODES:
            with self.subTest(language=language):
                request = self.factory.get('/', HTTP_ACCEPT_LANGUAGE=language)
                self.assertEqual(resolve_request_language(request), language)
                expected = 'en' if language in {'it', 'pt', 'nl', 'sv'} else language
                self.assertEqual(resolve_demo_request_language(request), expected)
                self.assertEqual(resolve_demo_language(language), expected)
                self.assertTrue(is_demo_project_description(get_demo_project_description(language)))
                self.assertTrue(is_demo_project_description(
                    get_demo_project_description(language, screenshot=True),
                ))

    def test_demo_individual_plants_share_one_perennial_plan_in_all_languages(self) -> None:
        names = {'de': 'Apfel', 'fr': 'Pommier', 'es': 'Manzano'}
        for language in SUPPORTED_LANGUAGE_CODES:
            with self.subTest(language=language):
                project = Project.objects.create(
                    name=f'Orchard {language}', slug=f'orchard-{language}',
                )
                populate_demo_project(project, language_code=language, current_year=2026)
                plan = PlantingPlan.objects.get(project=project, parcel__isnull=False)
                self.assertEqual(plan.crop.name, names.get(language, 'Apple'))
                self.assertEqual(plan.crop.variety, 'Topaz')
                # The general Kultur is planned like its varieties (#2395).
                general = get_general_crop(plan.crop)
                self.assertIsNotNone(general)
                self.assertEqual(
                    (general.planning_type, plan.crop.planning_type, plan.planning_type),
                    ('perennial', 'perennial', 'perennial'),
                )
                self.assertEqual(plan.season.start_date, date(2026, 1, 1))
                self.assertEqual(plan.clearing_date, date(2044, 4, 18))
                self.assertEqual(plan.estimated_canopy_diameter_m, Decimal('3.80'))
                self.assertIsNone(plan.area_usage_sqm)
                self.assertIsNone(plan.bed_id)
                self.assertTrue(Bed.objects.filter(field=plan.parcel).exists())
                self.assertEqual(
                    [(stem['x_m'], stem['y_m']) for stem in plan.individual_positions],
                    [(1.5, 4), (2, 8.5), (2, 13)],
                )
                self.assertEqual(len({stem['id'] for stem in plan.individual_positions}), 3)
                if language == 'de':
                    populate_demo_project(project, language_code=language, current_year=2026)
                    self.assertEqual(
                        PlantingPlan.objects.get(project=project, parcel__isnull=False)
                        .individual_positions, plan.individual_positions,
                    )

    def test_regional_tags_use_the_corresponding_demo(self) -> None:
        self.assertEqual(resolve_demo_language('fr-CA'), 'fr')
        self.assertEqual(resolve_demo_language('es_MX'), 'es')

    def test_incomplete_content_falls_back_as_a_whole(self) -> None:
        partial = deepcopy(DEMO_TEXT['fr'])
        del partial['beds']['karotte-2']
        blank_task = deepcopy(FEATURE_TEXT['fr'])
        blank_task['tasks'][0] = '  '
        for bundle, value in (
            (DEMO_TEXT, partial), (FEATURE_TEXT, {}), (FEATURE_TEXT, blank_task),
            (DEMO_ORCHARD_CROP_NAMES, ''),
        ):
            with self.subTest(bundle=bundle is DEMO_TEXT), patch.dict(bundle, {'fr': value}):
                self.assertEqual(resolve_demo_language('fr'), 'en')
                self.assertEqual(get_demo_project_name('fr'), get_demo_project_name('en'))
                self.assertEqual(
                    get_demo_project_description('fr'), get_demo_project_description('en'),
                )

    def test_incomplete_template_creates_a_consistently_english_demo(self) -> None:
        user = User.objects.create_user(username='fallback')
        with patch.dict(FEATURE_TEXT, {'fr': {}}):
            result = create_personal_demo_project(user=user, language_code='fr')
        self.assertEqual(result.project.name, DEMO_PROJECT_NAME_EN)
        self.assertTrue(Location.objects.filter(
            project=result.project, name='Farm Garden',
        ).exists())
        self.assertTrue(Task.objects.filter(
            project=result.project, title='Check irrigation',
        ).exists())
        self.assertFalse(Task.objects.filter(
            project=result.project, title="Contrôler l'irrigation",
        ).exists())

    def test_an_explicit_query_parameter_wins_over_the_demo_default(self) -> None:
        request = self.factory.get('/', {'language': 'en'})

        self.assertEqual(resolve_demo_request_language(request), 'en')

    def test_a_supported_accept_language_header_wins_over_the_demo_default(self) -> None:
        request = self.factory.get('/', HTTP_ACCEPT_LANGUAGE='en')

        self.assertEqual(resolve_demo_request_language(request), 'en')

    def test_the_stored_user_preference_wins_over_the_header(self) -> None:
        user = User.objects.create_user(username='pref', email='pref@example.com', password='pass12345', is_active=True)
        UserProjectSettings.objects.update_or_create(user=user, defaults={'ui_language': 'en'})
        request = self.factory.get('/', HTTP_ACCEPT_LANGUAGE='de')
        request.user = user

        self.assertEqual(resolve_demo_request_language(request), 'en')


class DemoRotationCasesTests(TestCase):
    """Every crop rotation and bed capacity case the demo shows on purpose.

    Mirrors the "Demo cases" table in docs/crop-rotation.md, so each row there
    can be checked by hand in a fresh demo project.
    """

    @classmethod
    def setUpTestData(cls) -> None:
        cls.result = create_or_reset_demo_project(language_code='de')
        cls.project = cls.result.project
        cls.year = demo_current_year()

    def setUp(self) -> None:
        self.service = RotationService(self.project.id, language_code='de')

    def plan(self, culture: str, bed: str, *, month: int | None = None) -> PlantingPlan:
        plans = PlantingPlan.objects.filter(
            project=self.project, planting_date__year=self.year, crop__name=culture, bed__name=bed,
        ).select_related('crop', 'bed', 'bed__field__location')
        if month is not None:
            plans = plans.filter(planting_date__month=month)
        return plans.get()

    def check(self, culture: str, bed: str, *, month: int | None = None) -> RotationResult:
        return self.service.check_plan(self.plan(culture, bed, month=month))

    def bed_options(self, plan: PlantingPlan) -> dict[str, dict]:
        rows = suggest_beds(
            self.service,
            crop=plan.crop,
            start=plan.planting_date,
            end=plan.harvest_end_date,
            exclude_plan_id=plan.pk,
            needed_area_sqm=plan.area_usage_sqm,
        )
        return {row['bed_name']: row for row in rows}

    def test_conflict_from_the_cultures_own_break(self) -> None:
        result = self.check('Kartoffel', 'Kartoffeln 1')

        self.assertEqual(result.status, STATUS_CONFLICT)
        finding = result.findings[0]
        self.assertEqual(finding.break_source, BREAK_SOURCE_CROP)
        self.assertEqual(finding.crop_label, 'Kartoffel')
        self.assertEqual(finding.break_years, 4)
        self.assertEqual(finding.year, self.year - 2)

    def test_conflict_from_the_family_default(self) -> None:
        result = self.check('Brokkoli', 'Kohlbeet')

        self.assertEqual(result.status, STATUS_CONFLICT)
        self.assertEqual(result.findings[0].break_source, BREAK_SOURCE_FAMILY)
        self.assertEqual(result.findings[0].break_years, 4)

    def test_conflict_where_the_previous_cultures_stricter_break_applies(self) -> None:
        result = self.check('Buschbohne', 'Bohnen')

        self.assertEqual(result.status, STATUS_CONFLICT)
        finding = result.findings[0]
        self.assertEqual(finding.previous_crop_label, 'Erbse')
        self.assertEqual(finding.crop_label, 'Erbse')
        self.assertEqual(finding.break_years, 5)
        self.assertEqual(finding.break_source, BREAK_SOURCE_CROP)

    def test_conflict_between_two_plans_in_the_same_year(self) -> None:
        spring = self.check('Pflücksalat', 'Salat 1', month=2)
        autumn = self.check('Pflücksalat', 'Salat 1', month=8)

        for result in (spring, autumn):
            self.assertEqual(result.status, STATUS_CONFLICT)
            self.assertEqual(result.findings[0].year, self.year)
            self.assertEqual(result.findings[0].break_source, BREAK_SOURCE_FAMILY)

    def test_conflict_through_a_plan_crossing_the_year_boundary(self) -> None:
        result = self.check('Lauch', 'Knoblauch & Lauch')

        self.assertEqual(result.status, STATUS_CONFLICT)
        finding = result.findings[0]
        self.assertEqual(finding.previous_crop_label, 'Knoblauch')
        self.assertEqual(finding.year, self.year)
        garlic = PlantingPlan.objects.get(pk=finding.previous_plan_id)
        self.assertEqual(garlic.planting_date.year, self.year - 1)
        self.assertEqual(garlic.harvest_end_date.year, self.year)

    def test_conflict_with_a_green_manure_of_the_same_family(self) -> None:
        result = self.check('Brokkoli', 'Kohlbeet')

        self.assertEqual(result.findings[0].previous_crop_label, 'Senf')
        self.assertEqual(result.findings[0].family_key, 'Brassicaceae')

    def test_accepted_conflict_records_user_and_date(self) -> None:
        plan = self.plan('Tomate', 'Tomatenreihe 1')

        self.assertEqual(self.service.check_plan(plan).status, STATUS_ACCEPTED)
        self.assertEqual(plan.rotation_conflict_accepted_by, self.result.user)
        self.assertIsNotNone(plan.rotation_conflict_accepted_at)
        self.assertTrue(plan.notes)

    def test_hint_for_a_heavy_feeder_after_a_heavy_feeder(self) -> None:
        result = self.check('Kartoffel', 'Kartoffeln 2')

        self.assertEqual(result.status, STATUS_HINT)
        self.assertEqual(result.findings[0].kind, KIND_NUTRIENT_HINT)
        self.assertEqual(result.findings[0].previous_crop_label, 'Zucchini (Costata Romanesco)')

    def test_no_hint_when_a_legume_came_in_between(self) -> None:
        result = self.check('Brokkoli', 'Brokkoli')

        self.assertEqual(result.status, STATUS_OK)
        self.assertEqual(result.findings[0].previous_crop_label, 'Erbse')

    def test_info_for_a_culture_without_a_plant_family(self) -> None:
        result = self.check('Erdbeere', 'Gründüngung Reserve')

        self.assertEqual(result.status, STATUS_INFO)
        self.assertEqual(result.findings[0].kind, KIND_NO_FAMILY)

    def test_info_for_a_family_without_a_break(self) -> None:
        for culture, bed in (('Phacelia', 'Gründüngung Reserve'), ('Zuckermais', 'Zuckermais')):
            with self.subTest(culture=culture):
                result = self.check(culture, bed)
                self.assertEqual(result.status, STATUS_INFO)
                self.assertEqual(result.findings[0].kind, KIND_NO_BREAK)

    def test_ok_for_a_bed_without_history(self) -> None:
        result = self.check('Karotte', 'Karotten 2')

        self.assertEqual(result.status, STATUS_OK)
        self.assertEqual(result.findings[0].kind, KIND_NO_HISTORY)

    def test_ok_after_a_different_family(self) -> None:
        result = self.check('Mangold', 'Kräuter & Mangold')

        self.assertEqual(result.status, STATUS_OK)
        finding = result.findings[0]
        self.assertEqual(finding.previous_crop_label, 'Pflücksalat (Lollo Bionda)')
        self.assertNotEqual(finding.previous_family_key, finding.family_key)

    def test_ok_for_the_same_family_outside_the_break(self) -> None:
        result = self.check('Zucchini', 'Kürbisbeet')

        self.assertEqual(result.status, STATUS_OK)
        self.assertEqual(result.findings[0].year, self.year - 3)

    def test_conflict_suggests_beds_in_another_location(self) -> None:
        plan = self.plan('Lauch', 'Knoblauch & Lauch')
        location = plan.bed.field.location.name

        matching = [
            row for row in self.bed_options(plan).values()
            if row['has_enough_area'] and row['status'] != STATUS_CONFLICT
        ]

        self.assertTrue(any(row['location_name'] != location for row in matching), matching)

    def test_partially_occupied_bed_with_enough_room_stays_selectable(self) -> None:
        option = self.bed_options(self.plan('Lauch', 'Knoblauch & Lauch'))['Zuckermais']

        self.assertTrue(option['has_enough_area'])
        self.assertTrue(option['is_partially_occupied'])
        self.assertEqual(option['free_area_sqm'], 12.0)
        self.assertEqual(option['bed_area_sqm'], 24.0)

    def test_leek_may_follow_the_beans_in_their_harvest_phase(self) -> None:
        """The leek starts on the first day after the beans' firm stage."""
        option = self.bed_options(self.plan('Lauch', 'Knoblauch & Lauch'))['Bohnen']

        self.assertTrue(option['has_enough_area'])
        self.assertEqual(option['free_area_sqm'], 24.0)

    def test_bed_without_enough_room_names_the_blocking_plan(self) -> None:
        self.project.allow_succession_during_harvest = False
        self.project.save(update_fields=['allow_succession_during_harvest'])

        option = self.bed_options(self.plan('Lauch', 'Knoblauch & Lauch'))['Bohnen']

        self.assertFalse(option['has_enough_area'])
        self.assertEqual(option['free_area_sqm'], 4.0)
        self.assertEqual(option['blocking_plan']['crop_label'], 'Buschbohne')
        self.assertEqual(option['blocking_plan']['end_date'], f'{self.year}-08-10')

    def test_copying_the_season_shows_conflicts_and_a_hint(self) -> None:
        source = Season.objects.get(project=self.project, start_date__year=self.year)
        target = self.project.seasons.get(start_date__year=self.year + 1)
        pairs, _, _, _ = build_planting_plan_copies(source_season=source, target_season=target)

        preview = preview_season_copy(self.service, pairs)

        self.assertGreaterEqual(preview['conflict_count'], 1)
        self.assertGreaterEqual(preview['hint_count'], 1)
        hints = [item['crop_label'] for item in preview['items'] if item['status'] == STATUS_HINT]
        self.assertIn('Zuckermais', hints)

    def test_no_bed_is_overbooked(self) -> None:
        """Every seeded plan passes the capacity rule of the save check."""
        plans = PlantingPlan.objects.filter(project=self.project, bed__isnull=False)
        for plan in plans.select_related('bed'):
            end = plan.harvest_end_date or plan.harvest_date or plan.planting_date
            capacity = calculate_bed_capacity(
                plan.bed, start=plan.planting_date, end=end, exclude_plan_id=plan.pk,
            )
            self.assertTrue(
                capacity.has_room_for(plan.area_usage_sqm),
                f'{plan} needs {plan.area_usage_sqm} m², {capacity.free_area_sqm} free',
            )


class DemoLettuceTests(TestCase):
    """The demo's butterhead and leaf lettuce and their species links (#2763)."""

    def lettuce_names(self, language: str) -> tuple[str, str]:
        crops = DEMO_TEXT[resolve_demo_language(language)]['crops']
        return crops['kopfsalat'][0], crops['pfluecksalat'][0]

    def lettuces(self, project: Project, language: str) -> list[Crop]:
        return list(Crop.objects.filter(
            project=project, name__in=self.lettuce_names(language),
        ).order_by('name', 'variety'))

    def create_species(self, name: str, english: str) -> CropSpecies:
        species = CropSpecies.objects.create(name=name)
        for language, common_name in (('de', name), ('en', english)):
            CropSpeciesTranslation.objects.create(
                species=species, language_code=language, common_name=common_name,
            )
        return species

    def test_without_the_specific_species_no_lettuce_links_to_the_broad_one(self) -> None:
        # The starter data lists "Kopfsalat" only as a synonym of "Salat".
        self.assertEqual(find_species_by_common_name('Kopfsalat').name, 'Salat')
        for language in SUPPORTED_LANGUAGE_CODES:
            with self.subTest(language=language):
                project = create_or_reset_demo_project(language_code=language).project
                lettuces = self.lettuces(project, language)

                self.assertEqual(len(lettuces), 4)
                self.assertEqual({crop.crop_species_id for crop in lettuces}, {None})
                # Varieties cannot inherit without a species, so they store the values.
                for crop in lettuces:
                    self.assertEqual(crop.crop_family_id, 'Asteraceae')
                    self.assertTrue(crop.row_spacing_m)
                    self.assertTrue(crop.cultivation_types)
                    self.assertTrue(crop.harvest_duration_days)

    def test_links_the_butterhead_and_leaf_lettuce_species_when_they_exist(self) -> None:
        butterhead = self.create_species('Kopfsalat', 'Butterhead lettuce')
        leaf = self.create_species('Pflücksalat', 'Leaf lettuce')
        for language in SUPPORTED_LANGUAGE_CODES:
            with self.subTest(language=language):
                project = create_or_reset_demo_project(language_code=language).project
                butterhead_name, leaf_name = self.lettuce_names(language)

                linked = {
                    (crop.name, crop.crop_species_id)
                    for crop in self.lettuces(project, language)
                }

                self.assertEqual(
                    linked, {(butterhead_name, butterhead.pk), (leaf_name, leaf.pk)},
                )

    def test_missing_leaf_species_leaves_only_the_leaf_lettuce_unlinked(self) -> None:
        butterhead = self.create_species('Kopfsalat', 'Butterhead lettuce')

        project = create_or_reset_demo_project().project

        self.assertEqual(
            {(crop.name, crop.crop_species_id) for crop in self.lettuces(project, 'de')},
            {('Kopfsalat', butterhead.pk), ('Pflücksalat', None)},
        )

    def test_reset_keeps_every_lettuce_plan_on_the_new_crops(self) -> None:
        project = create_or_reset_demo_project().project

        create_or_reset_demo_project()

        plans = PlantingPlan.objects.filter(
            project=project, crop__name__in=self.lettuce_names('de'),
        ).values_list('crop__name', 'crop__variety')
        self.assertEqual(
            Counter(plans),
            Counter({('Pflücksalat', 'Lollo Bionda'): 7, ('Kopfsalat', 'Maikönig'): 1}),
        )

    def test_public_demo_library_has_both_lettuces_and_no_broad_one(self) -> None:
        project = create_or_reset_demo_project().project

        populate_public_demo_library_from_project(project)

        names = set(
            PublicCrop.objects.filter(source_project=project).values_list('name', flat=True)
        )
        self.assertTrue({'Kopfsalat', 'Pflücksalat'} <= names)
        self.assertNotIn('Salat', names)

    def test_lettuce_plans_keep_germination_and_timing_hints_with_and_without_species(self) -> None:
        for linked in (False, True):
            if linked:
                self.create_species('Kopfsalat', 'Butterhead lettuce')
                self.create_species('Pflücksalat', 'Leaf lettuce')
            with self.subTest(linked=linked), patch(
                'farm.services.demo_project.timezone.localdate', return_value=date(2026, 12, 22),
            ):
                project = create_or_reset_demo_project().project
                checker = TimingWindowChecker(project.id)
                plans = PlantingPlan.objects.filter(
                    project=project, crop__name__in=['Kopfsalat', 'Pflücksalat'],
                ).select_related('crop', 'bed')

                findings = set()
                for plan in plans:
                    self.assertEqual(len(checker.applicable_windows(plan)), 4)
                    findings.update(
                        (plan.crop.name, finding.kind, finding.checked_date)
                        for finding in checker.check_plan(plan)
                    )
                spring = plans.get(bed__name='Salat 1', planting_date=date(2026, 2, 18))

                self.assertEqual(findings, {
                    ('Pflücksalat', 'pre_cultivation', date(2026, 1, 25)),
                    ('Pflücksalat', 'planting', date(2026, 2, 18)),
                    ('Kopfsalat', 'direct_sowing', date(2026, 11, 14)),
                })
                self.assertIsNotNone(check_germination(spring, checker)['expected_emergence'])


class DemoBulkPlanInsertTests(TestCase):
    """Demo plans skip ``PlantingPlan.save()``; they must store what it would."""

    # Keys and timestamps that differ between any two seeded projects.
    UNCOMPARED = frozenset({
        'id', 'project_id', 'crop_id', 'bed_id', 'parcel_id', 'site_id', 'season_id',
        'growing_method_id', 'copied_from_plan_id', 'individual_positions',
        'created_at', 'updated_at', 'rotation_conflict_accepted_at',
    })

    def _seeded_plans(self, slug: str) -> list[dict[str, object]]:
        project = Project.objects.create(name=slug, slug=slug)
        populate_demo_project(project, language_code='de', current_year=2026)
        return [
            {
                **{
                    field.attname: getattr(plan, field.attname)
                    for field in PlantingPlan._meta.concrete_fields
                    if field.attname not in self.UNCOMPARED
                },
                'crop': (plan.crop.name, plan.crop.variety),
                'area': [area and area.name for area in (plan.bed, plan.parcel, plan.site)],
                'season': plan.season.start_date,
                # Stem IDs are derived from the project; the coordinates are not.
                'positions': [(stem['x_m'], stem['y_m']) for stem in plan.individual_positions],
            }
            for plan in PlantingPlan.objects.filter(project=project)
            .select_related('crop', 'bed', 'parcel', 'site', 'season')
            .order_by('pk')
        ]

    def test_bulk_inserted_plans_match_saved_ones(self) -> None:
        bulk_inserted = self._seeded_plans('demo-bulk-plans')

        def save_each(plans: list[PlantingPlan]) -> None:
            for plan in plans:
                plan.save()

        with patch.object(PlantingPlan.objects, 'bulk_create', side_effect=save_each) as insert:
            saved = self._seeded_plans('demo-saved-plans')

        insert.assert_called_once()
        self.assertEqual(bulk_inserted, saved)
