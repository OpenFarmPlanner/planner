"""Crop rotation (Fruchtfolge) rules, acceptance, and the rotation endpoints.

The pure rule tests drive :func:`evaluate_rotation` directly with hand-built
occupancies; the API tests below go through the real plant-family list that
the migrations seed (Brassicaceae 4 years, Amaryllidaceae 3, Poaceae none).
"""

from datetime import date, timedelta

from django.test import SimpleTestCase
from django.utils import timezone
from rest_framework import status

from crops.models import CropSpecies
from farm.models import Bed, Crop, PlantingPlan, Season
from farm.services.crop_rotation import (
    BREAK_SOURCE_CROP,
    BREAK_SOURCE_FAMILY,
    KIND_FAMILY_CONFLICT,
    KIND_NO_BREAK,
    KIND_NO_FAMILY,
    KIND_NO_HISTORY,
    KIND_NUTRIENT_HINT,
    KIND_OK,
    KIND_PREVIOUS_NO_FAMILY,
    STATUS_ACCEPTED,
    STATUS_CONFLICT,
    STATUS_HINT,
    STATUS_INFO,
    STATUS_OK,
    RotationCrop,
    RotationOccupancy,
    evaluate_rotation,
)
from farm.tests.api_base import ProjectApiTestCase


def rotation_crop(
    crop_id: int,
    label: str,
    family: str | None = 'Brassicaceae',
    break_years: int | None = 3,
    break_source: str | None = BREAK_SOURCE_FAMILY,
    nutrient_demand: str = '',
    is_soil_improver: bool = False,
) -> RotationCrop:
    return RotationCrop(
        crop_id=crop_id,
        label=label,
        family_key=family,
        family_name=family,
        break_years=break_years,
        break_source=break_source if break_years is not None else None,
        settings_crop_id=crop_id,
        settings_crop_label=label,
        nutrient_demand=nutrient_demand,
        is_soil_improver=is_soil_improver,
    )


def occupancy(
    plan_id: int,
    crop: RotationCrop,
    start: date,
    end: date | None = None,
    bed_id: int = 1,
    perennial: bool = False,
    firm_end: date | None = None,
) -> RotationOccupancy:
    return RotationOccupancy(
        plan_id=plan_id, bed_id=bed_id, start=start, end=end or start, crop=crop,
        is_perennial=perennial, firm_end=firm_end,
    )


CABBAGE = rotation_crop(1, 'Kohl', nutrient_demand='high')
MUSTARD = rotation_crop(2, 'Senf')
CARROT = rotation_crop(3, 'Karotte', family='Apiaceae', nutrient_demand='low')
GARLIC = rotation_crop(4, 'Knoblauch', family='Amaryllidaceae')
ONION = rotation_crop(5, 'Zwiebel', family='Amaryllidaceae')
BEAN = rotation_crop(6, 'Bohne', family='Fabaceae', is_soil_improver=True)
TOMATO = rotation_crop(7, 'Tomate', family='Solanaceae', nutrient_demand='high')


class RotationRuleTest(SimpleTestCase):
    """The rules of docs/crop-rotation.md, without the database."""

    def test_same_family_within_break_is_a_conflict_with_earliest_year(self):
        result = evaluate_rotation(
            occupancy(10, CABBAGE, date(2026, 4, 1), date(2026, 8, 1)),
            [occupancy(1, MUSTARD, date(2025, 5, 1), date(2025, 7, 1))],
        )

        self.assertEqual(result.status, STATUS_CONFLICT)
        finding = result.findings[0]
        self.assertEqual(finding.kind, KIND_FAMILY_CONFLICT)
        self.assertEqual(finding.previous_crop_label, 'Senf')
        self.assertEqual(finding.year, 2025)
        self.assertEqual(finding.break_years, 3)
        self.assertEqual(finding.earliest_year, 2029)
        self.assertEqual(finding.break_source, BREAK_SOURCE_FAMILY)

    def test_family_is_allowed_again_from_last_year_plus_break_plus_one(self):
        result = evaluate_rotation(
            occupancy(10, CABBAGE, date(2029, 4, 1)),
            [
                occupancy(1, MUSTARD, date(2025, 5, 1)),
                occupancy(2, CARROT, date(2028, 4, 1)),
            ],
        )

        self.assertEqual(result.status, STATUS_OK)
        finding = result.findings[0]
        self.assertEqual(finding.kind, KIND_OK)
        self.assertEqual(finding.year, 2025)
        self.assertEqual(finding.previous_crop_label, 'Karotte')

    def test_same_year_is_a_conflict_when_break_is_at_least_one(self):
        one_year = rotation_crop(1, 'Kohl', break_years=1)

        result = evaluate_rotation(
            occupancy(10, one_year, date(2026, 8, 1)),
            [occupancy(1, one_year, date(2026, 4, 1))],
        )

        self.assertEqual(result.status, STATUS_CONFLICT)
        self.assertEqual(result.findings[0].earliest_year, 2028)

    def test_break_of_zero_never_conflicts(self):
        no_break = rotation_crop(1, 'Kohl', break_years=0, break_source=BREAK_SOURCE_CROP)

        result = evaluate_rotation(
            occupancy(10, no_break, date(2026, 8, 1)),
            [occupancy(1, no_break, date(2026, 4, 1))],
        )

        self.assertEqual(result.status, STATUS_OK)

    def test_plan_across_year_boundary_occupies_both_years(self):
        """Garlic planted in October and harvested in July blocks its family
        from its harvest year on, not only from its planting year."""
        garlic = occupancy(1, GARLIC, date(2025, 10, 15), date(2026, 7, 15))

        result = evaluate_rotation(occupancy(10, ONION, date(2029, 4, 1)), [garlic])

        self.assertEqual(result.status, STATUS_CONFLICT)
        self.assertEqual(result.findings[0].year, 2026)
        self.assertEqual(result.findings[0].earliest_year, 2030)

    def test_plan_across_year_boundary_conflicts_with_a_plan_in_its_second_year(self):
        garlic = occupancy(1, GARLIC, date(2025, 10, 15), date(2026, 7, 15))
        onion = occupancy(2, ONION, date(2026, 7, 16), date(2026, 9, 1))

        self.assertEqual(evaluate_rotation(onion, [garlic]).status, STATUS_CONFLICT)
        # Both occupy 2026, so the earlier plan is flagged for the later one too.
        self.assertEqual(evaluate_rotation(garlic, [onion]).status, STATUS_CONFLICT)

    def test_a_later_plan_does_not_flag_an_earlier_one(self):
        earlier = occupancy(1, CABBAGE, date(2025, 4, 1))
        later = occupancy(2, MUSTARD, date(2026, 4, 1))

        self.assertEqual(evaluate_rotation(later, [earlier]).status, STATUS_CONFLICT)
        self.assertNotEqual(evaluate_rotation(earlier, [later]).status, STATUS_CONFLICT)

    def test_break_from_the_culture_is_reported_as_such(self):
        own_break = rotation_crop(1, 'Kohl', break_years=5, break_source=BREAK_SOURCE_CROP)

        result = evaluate_rotation(
            occupancy(10, own_break, date(2026, 4, 1)),
            [occupancy(1, MUSTARD, date(2022, 4, 1))],
        )

        finding = result.findings[0]
        self.assertEqual(finding.break_years, 5)
        self.assertEqual(finding.break_source, BREAK_SOURCE_CROP)
        self.assertEqual(finding.crop_label, 'Kohl')
        self.assertEqual(finding.earliest_year, 2028)

    def test_stricter_break_of_the_previous_culture_wins(self):
        short = rotation_crop(1, 'Radieschen', break_years=1, break_source=BREAK_SOURCE_CROP)
        strict = rotation_crop(2, 'Rosenkohl', break_years=4, break_source=BREAK_SOURCE_CROP)

        result = evaluate_rotation(
            occupancy(10, short, date(2026, 4, 1)),
            [occupancy(1, strict, date(2023, 4, 1))],
        )

        self.assertEqual(result.status, STATUS_CONFLICT)
        finding = result.findings[0]
        self.assertEqual(finding.break_years, 4)
        self.assertEqual(finding.crop_label, 'Rosenkohl')
        self.assertEqual(finding.earliest_year, 2028)

    def test_missing_family_is_info_not_ok(self):
        unknown = rotation_crop(1, 'Unbekannt', family=None, break_years=None)

        result = evaluate_rotation(
            occupancy(10, unknown, date(2026, 4, 1)),
            [occupancy(1, CABBAGE, date(2025, 4, 1))],
        )

        self.assertEqual(result.status, STATUS_INFO)
        self.assertEqual(result.findings[0].kind, KIND_NO_FAMILY)

    def test_missing_break_is_info(self):
        grass = rotation_crop(1, 'Mais', family='Poaceae', break_years=None)

        result = evaluate_rotation(
            occupancy(10, grass, date(2026, 4, 1)),
            [occupancy(1, grass, date(2025, 4, 1))],
        )

        self.assertEqual(result.status, STATUS_INFO)
        self.assertEqual(result.findings[0].kind, KIND_NO_BREAK)

    def test_bed_without_earlier_plans_is_never_not_checkable(self):
        unknown = rotation_crop(1, 'Unbekannt', family=None, break_years=None)
        grass = rotation_crop(2, 'Mais', family='Poaceae', break_years=None)

        for crop in (unknown, grass, CABBAGE):
            with self.subTest(crop=crop.label):
                result = evaluate_rotation(occupancy(10, crop, date(2026, 4, 1)), [])

                self.assertEqual(result.status, STATUS_OK)
                self.assertEqual([finding.kind for finding in result.findings], [KIND_NO_HISTORY])

    def test_missing_family_names_the_culture(self):
        unknown = rotation_crop(1, 'Erdbeere', family=None, break_years=None)

        result = evaluate_rotation(
            occupancy(10, unknown, date(2026, 4, 1)),
            [occupancy(1, CARROT, date(2020, 4, 1))],
        )

        self.assertEqual(result.status, STATUS_INFO)
        self.assertEqual(len(result.findings), 1)
        self.assertEqual(result.findings[0].kind, KIND_NO_FAMILY)
        self.assertEqual(result.findings[0].crop_label, 'Erdbeere')

    def test_missing_break_with_a_different_family_before_is_info(self):
        grass = rotation_crop(1, 'Mais', family='Poaceae', break_years=None)

        result = evaluate_rotation(
            occupancy(10, grass, date(2026, 4, 1)),
            [occupancy(1, CARROT, date(2019, 4, 1))],
        )

        self.assertEqual(result.status, STATUS_INFO)
        self.assertEqual([finding.kind for finding in result.findings], [KIND_NO_BREAK])
        self.assertEqual(result.findings[0].crop_label, 'Mais')

    def test_previous_culture_without_family_in_the_window_is_info(self):
        unknown = rotation_crop(2, 'Erdbeere', family=None, break_years=None)

        result = evaluate_rotation(
            occupancy(10, CABBAGE, date(2026, 4, 1)),
            [occupancy(1, unknown, date(2024, 4, 1)), occupancy(2, CARROT, date(2025, 4, 1))],
        )

        self.assertEqual(result.status, STATUS_INFO)
        self.assertEqual(len(result.findings), 1)
        finding = result.findings[0]
        self.assertEqual(finding.kind, KIND_PREVIOUS_NO_FAMILY)
        self.assertEqual(finding.previous_crop_label, 'Erdbeere')
        self.assertEqual(finding.previous_plan_id, 1)
        self.assertEqual(finding.year, 2024)

    def test_previous_culture_without_family_outside_the_window_is_ignored(self):
        unknown = rotation_crop(2, 'Erdbeere', family=None, break_years=None)

        result = evaluate_rotation(
            occupancy(10, CABBAGE, date(2026, 4, 1)),
            [occupancy(1, unknown, date(2022, 4, 1)), occupancy(2, CARROT, date(2025, 4, 1))],
        )

        self.assertEqual(result.status, STATUS_OK)
        self.assertEqual(result.findings[0].kind, KIND_OK)

    def test_missing_family_outside_the_cultures_own_break_is_ok(self):
        unknown = rotation_crop(
            1, 'Erdbeere', family=None, break_years=2, break_source=BREAK_SOURCE_CROP,
        )

        result = evaluate_rotation(
            occupancy(10, unknown, date(2026, 4, 1)),
            [occupancy(1, CARROT, date(2023, 4, 1))],
        )

        self.assertEqual(result.status, STATUS_OK)
        self.assertEqual(result.findings[0].kind, KIND_NO_HISTORY)

    def test_several_reasons_are_all_reported(self):
        unknown = rotation_crop(1, 'Erdbeere', family=None, break_years=None)
        other_unknown = rotation_crop(2, 'Rhabarber', family=None, break_years=None)

        result = evaluate_rotation(
            occupancy(10, unknown, date(2026, 4, 1)),
            [
                occupancy(1, other_unknown, date(2025, 4, 1)),
                occupancy(2, other_unknown, date(2018, 4, 1)),
                occupancy(3, CARROT, date(2024, 4, 1)),
            ],
        )

        self.assertEqual(result.status, STATUS_INFO)
        self.assertEqual(
            [
                (finding.kind, finding.previous_crop_label, finding.year)
                for finding in result.findings
            ],
            [
                (KIND_NO_FAMILY, None, None),
                (KIND_PREVIOUS_NO_FAMILY, 'Rhabarber', 2018),
                (KIND_PREVIOUS_NO_FAMILY, 'Rhabarber', 2025),
            ],
        )

    def test_bed_without_history_in_the_checked_years_is_ok(self):
        result = evaluate_rotation(
            occupancy(10, CABBAGE, date(2026, 4, 1)),
            [occupancy(1, CARROT, date(2020, 4, 1))],
        )

        self.assertEqual(result.status, STATUS_OK)
        self.assertEqual(result.findings[0].kind, KIND_NO_HISTORY)

    def test_heavy_feeder_after_heavy_feeder_is_a_hint(self):
        result = evaluate_rotation(
            occupancy(10, TOMATO, date(2026, 5, 1)),
            [occupancy(1, CABBAGE, date(2025, 4, 1), date(2025, 9, 1))],
        )

        self.assertEqual(result.status, STATUS_HINT)
        self.assertEqual(result.findings[0].kind, KIND_NUTRIENT_HINT)
        self.assertEqual(result.findings[0].previous_crop_label, 'Kohl')

    def test_legume_in_between_suppresses_the_hint(self):
        result = evaluate_rotation(
            occupancy(10, TOMATO, date(2026, 5, 1)),
            [
                occupancy(1, CABBAGE, date(2025, 4, 1), date(2025, 7, 1)),
                occupancy(2, BEAN, date(2025, 7, 15), date(2025, 9, 30)),
            ],
        )

        self.assertEqual(result.status, STATUS_OK)

    def test_green_manure_counts_with_its_family(self):
        """Senf as green manure is still a Brassicaceae on the bed."""
        green_mustard = rotation_crop(2, 'Senf', is_soil_improver=True)

        result = evaluate_rotation(
            occupancy(10, CABBAGE, date(2026, 4, 1)),
            [occupancy(1, green_mustard, date(2025, 8, 1), date(2025, 10, 1))],
        )

        self.assertEqual(result.status, STATUS_CONFLICT)

    def test_accepted_conflict_keeps_its_findings(self):
        result = evaluate_rotation(
            occupancy(10, CABBAGE, date(2026, 4, 1)),
            [occupancy(1, MUSTARD, date(2025, 4, 1))],
            accepted=True,
        )

        self.assertEqual(result.status, STATUS_ACCEPTED)
        self.assertEqual(result.findings[0].kind, KIND_FAMILY_CONFLICT)


class ConcurrentPlantingRuleTest(SimpleTestCase):
    """Plantings that grow at the same time are no previous crop of each other (#3206)."""

    LETTUCE = rotation_crop(20, 'Salat', family='Asteraceae', nutrient_demand='high')
    ENDIVE = rotation_crop(21, 'Endivie', family='Asteraceae', nutrient_demand='high')

    def test_concurrent_family_members_do_not_conflict_whichever_starts_first(self):
        first = occupancy(1, self.LETTUCE, date(2026, 4, 1), date(2026, 6, 30))
        second = occupancy(2, self.ENDIVE, date(2026, 6, 30), date(2026, 9, 1))

        for candidate, other in ((first, second), (second, first)):
            result = evaluate_rotation(candidate, [other])
            self.assertEqual(result.status, STATUS_OK)
            self.assertEqual([finding.kind for finding in result.findings], [KIND_NO_HISTORY])
            self.assertFalse(result.family_seen_on_bed)

    def test_planting_after_the_last_firm_day_still_conflicts(self):
        first = occupancy(
            1, self.LETTUCE, date(2026, 4, 1), date(2026, 7, 31), firm_end=date(2026, 6, 13),
        )

        in_firm_stage = occupancy(2, self.ENDIVE, date(2026, 6, 13), date(2026, 9, 1))
        in_harvest_phase = occupancy(3, self.ENDIVE, date(2026, 6, 14), date(2026, 9, 1))
        after = occupancy(4, self.ENDIVE, date(2026, 8, 1), date(2026, 10, 1))

        self.assertEqual(evaluate_rotation(in_firm_stage, [first]).status, STATUS_OK)
        for follower in (in_harvest_phase, after):
            self.assertEqual(evaluate_rotation(follower, [first]).status, STATUS_CONFLICT)
            self.assertEqual(evaluate_rotation(first, [follower]).status, STATUS_CONFLICT)

    def test_each_concurrent_planting_is_checked_against_earlier_and_later_ones(self):
        earlier = occupancy(1, self.LETTUCE, date(2025, 4, 1), date(2025, 6, 1))
        left = occupancy(2, self.LETTUCE, date(2026, 4, 1), date(2026, 6, 1))
        right = occupancy(3, self.ENDIVE, date(2026, 4, 15), date(2026, 6, 15))
        later = occupancy(4, self.LETTUCE, date(2027, 4, 1), date(2027, 6, 1))
        plans = [earlier, left, right, later]

        for candidate, previous_ids in ((left, {1}), (right, {1}), (later, {1, 2, 3})):
            result = evaluate_rotation(candidate, plans)
            self.assertEqual(result.status, STATUS_CONFLICT)
            self.assertEqual(
                {f.previous_plan_id for f in result.findings if f.kind == KIND_FAMILY_CONFLICT},
                previous_ids,
            )

    def test_only_concurrent_plans_are_told_apart_from_an_empty_bed(self):
        candidate = occupancy(1, CABBAGE, date(2026, 5, 1), date(2026, 8, 1))
        beside = occupancy(2, CARROT, date(2026, 4, 1), date(2026, 7, 1))
        long_ago = occupancy(3, CARROT, date(2019, 4, 1), date(2019, 7, 1))
        earlier = occupancy(4, GARLIC, date(2025, 4, 1), date(2025, 7, 1))

        for others, kind, has_concurrent in (
            ([], KIND_NO_HISTORY, False),
            ([long_ago], KIND_NO_HISTORY, False),
            ([beside], KIND_NO_HISTORY, True),
            ([beside, long_ago], KIND_NO_HISTORY, True),
            ([beside, earlier], KIND_OK, False),
        ):
            with self.subTest(others=[other.plan_id for other in others]):
                result = evaluate_rotation(candidate, others)
                self.assertEqual(result.status, STATUS_OK)
                finding = result.findings[0]
                self.assertEqual(finding.kind, kind)
                self.assertEqual(finding.has_concurrent_plans, has_concurrent)
                if kind == KIND_OK:
                    self.assertEqual(finding.previous_crop_label, 'Knoblauch')

    def test_concurrent_heavy_feeder_gives_no_nutrient_hint(self):
        cabbage = occupancy(1, CABBAGE, date(2026, 4, 1), date(2026, 8, 1))
        tomato = occupancy(2, TOMATO, date(2026, 5, 1), date(2026, 9, 1))

        self.assertEqual(evaluate_rotation(tomato, [cabbage]).status, STATUS_OK)

    def test_concurrent_culture_without_family_is_no_missing_data_reason(self):
        unknown = rotation_crop(9, 'Phacelia', family=None, break_years=None)
        neighbour = occupancy(1, unknown, date(2026, 3, 1), date(2026, 7, 1))

        self.assertEqual(
            evaluate_rotation(occupancy(2, CABBAGE, date(2026, 4, 1)), [neighbour]).status,
            STATUS_OK,
        )

    def test_plans_without_durations_only_meet_on_the_same_day(self):
        first = occupancy(1, self.LETTUCE, date(2026, 4, 1))

        same_day = occupancy(2, self.ENDIVE, date(2026, 4, 1))
        next_day = occupancy(3, self.ENDIVE, date(2026, 4, 2))

        self.assertEqual(evaluate_rotation(same_day, [first]).status, STATUS_OK)
        self.assertEqual(evaluate_rotation(next_day, [first]).status, STATUS_CONFLICT)

    def test_accepted_conflict_that_no_longer_exists_is_ok(self):
        first = occupancy(1, self.LETTUCE, date(2026, 4, 1), date(2026, 6, 1))
        second = occupancy(2, self.ENDIVE, date(2026, 4, 1), date(2026, 6, 1))

        self.assertEqual(evaluate_rotation(second, [first], accepted=True).status, STATUS_OK)


class PerennialRotationRuleTest(SimpleTestCase):
    """A perennial planting is checked like any distinct planting cycle (#2395)."""

    # Chives kept for years: a perennial planting of the allium family.
    CHIVES = rotation_crop(8, 'Schnittlauch', family='Amaryllidaceae')

    def perennial(self, plan_id: int, start: date, removal: date) -> RotationOccupancy:
        return occupancy(plan_id, self.CHIVES, start, removal, perennial=True)

    def test_perennial_planting_after_the_family_within_the_break_is_a_conflict(self):
        result = evaluate_rotation(
            self.perennial(10, date(2026, 4, 1), date(2030, 3, 31)),
            [occupancy(1, GARLIC, date(2024, 10, 1), date(2025, 7, 1))],
        )

        self.assertEqual(result.status, STATUS_CONFLICT)
        finding = result.findings[0]
        self.assertEqual(finding.previous_plan_id, 1)
        self.assertEqual(finding.earliest_year, 2029)

    def test_perennial_planting_after_the_break_is_ok(self):
        result = evaluate_rotation(
            self.perennial(10, date(2029, 4, 1), date(2033, 3, 31)),
            [occupancy(1, GARLIC, date(2024, 10, 1), date(2025, 7, 1))],
        )

        self.assertEqual(result.status, STATUS_OK)

    def test_later_planting_counts_the_break_from_the_perennial_removal_year(self):
        before_break = evaluate_rotation(
            occupancy(20, ONION, date(2032, 4, 1), date(2032, 8, 1)),
            [self.perennial(10, date(2026, 4, 1), date(2030, 3, 31))],
        )
        after_break = evaluate_rotation(
            occupancy(20, ONION, date(2034, 4, 1), date(2034, 8, 1)),
            [self.perennial(10, date(2026, 4, 1), date(2030, 3, 31))],
        )

        self.assertEqual(before_break.status, STATUS_CONFLICT)
        self.assertEqual(before_break.findings[0].year, 2030)
        self.assertEqual(before_break.findings[0].earliest_year, 2034)
        self.assertEqual(after_break.status, STATUS_OK)

    def test_a_later_planting_during_the_standing_time_does_not_flag_the_perennial(self):
        perennial = self.perennial(10, date(2026, 4, 1), date(2030, 3, 31))
        later = occupancy(20, ONION, date(2028, 4, 1), date(2028, 8, 1))

        self.assertEqual(evaluate_rotation(perennial, [later]).status, STATUS_OK)
        flagged = evaluate_rotation(later, [perennial])
        self.assertEqual(flagged.status, STATUS_CONFLICT)
        self.assertEqual(flagged.findings[0].previous_plan_id, 10)

    def test_a_continuing_perennial_never_conflicts_with_itself(self):
        perennial = self.perennial(10, date(2026, 4, 1), date(2030, 3, 31))

        result = evaluate_rotation(perennial, [perennial])

        self.assertEqual(result.status, STATUS_OK)
        self.assertEqual(result.findings[0].kind, KIND_NO_HISTORY)

    def test_plantings_sharing_the_first_year_still_flag_each_other(self):
        perennial = self.perennial(10, date(2026, 4, 1), date(2030, 3, 31))
        same_year = occupancy(20, ONION, date(2026, 6, 1), date(2026, 9, 1))

        self.assertEqual(evaluate_rotation(perennial, [same_year]).status, STATUS_CONFLICT)
        self.assertEqual(evaluate_rotation(same_year, [perennial]).status, STATUS_CONFLICT)


class CropRotationApiTest(ProjectApiTestCase):
    """Rotation status on planting plans, acceptance, and the rotation endpoints."""

    def setUp(self):
        super().setUp()
        self.season_2025 = Season.objects.create(
            project=self.project, start_date=date(2025, 1, 1), end_date=date(2025, 12, 31),
        )
        self.season_2026 = Season.objects.create(
            project=self.project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
        )
        self.client.defaults['HTTP_X_SEASON_ID'] = str(self.season_2026.id)
        self.client.defaults['HTTP_ACCEPT_LANGUAGE'] = 'de'
        self.other_bed = Bed.objects.create(name='Beet 2', field=self.field, area_sqm=10, project=self.project)
        self.kale = Crop.objects.create(
            name='Grünkohl', project=self.project, crop_family_id='Brassicaceae',
            growth_duration_days=90, harvest_duration_days=30, nutrient_demand='high',
        )
        self.broccoli = Crop.objects.create(
            name='Brokkoli', project=self.project, crop_family_id='Brassicaceae',
            growth_duration_days=70, harvest_duration_days=14,
        )
        self.carrot = Crop.objects.create(
            name='Karotte', project=self.project, crop_family_id='Apiaceae',
            growth_duration_days=100, harvest_duration_days=30, nutrient_demand='low',
        )

    def plan(self, crop: Crop, bed: Bed, planting_date: date, season: Season, **extra) -> PlantingPlan:
        return PlantingPlan.objects.create(
            crop=crop, bed=bed, planting_date=planting_date, season=season,
            project=self.project, area_usage_sqm=5, **extra,
        )

    def test_list_reports_conflict_with_findings(self):
        self.plan(self.kale, self.bed, date(2025, 4, 1), self.season_2025)
        current = self.plan(self.broccoli, self.bed, date(2026, 4, 1), self.season_2026)

        response = self.client.get('/openfarmplanner/api/planting-plans/')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = next(item for item in response.data['results'] if item['id'] == current.id)
        self.assertEqual(row['rotation_status'], STATUS_CONFLICT)
        finding = row['rotation_findings'][0]
        self.assertEqual(finding['previous_crop_label'], 'Grünkohl')
        self.assertEqual(finding['family_key'], 'Brassicaceae')
        self.assertEqual(finding['family_name'], 'Kreuzblütler')
        self.assertEqual(finding['year'], 2025)
        self.assertEqual(finding['break_years'], 4)
        self.assertEqual(finding['earliest_year'], 2030)
        self.assertEqual(finding['break_source'], BREAK_SOURCE_FAMILY)

    def test_perennial_planting_is_checked_before_and_after_its_standing_time(self):
        """No blanket exemption (#2395): distinct cycles around the removal date count."""
        season_2027 = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        perennial_kale = Crop.objects.create(
            name='Ewiger Kohl', project=self.project, crop_family_id='Brassicaceae',
            planning_type='perennial', standing_time_years=3,
        )
        self.plan(self.kale, self.bed, date(2025, 4, 1), self.season_2025)
        perennial = self.plan(
            perennial_kale, self.bed, date(2026, 4, 1), self.season_2026,
            planning_type='perennial', clearing_date=date(2029, 3, 31),
        )
        season_2031 = Season.objects.create(
            project=self.project, start_date=date(2031, 1, 1), end_date=date(2031, 12, 31),
        )
        later = self.plan(self.broccoli, self.bed, date(2031, 4, 1), season_2031)

        def row(plan_id: int, season: Season) -> dict:
            response = self.client.get(
                '/openfarmplanner/api/planting-plans/', HTTP_X_SEASON_ID=str(season.id),
            )
            self.assertEqual(response.status_code, status.HTTP_200_OK)
            return next(item for item in response.data['results'] if item['id'] == plan_id)

        established = row(perennial.id, self.season_2026)
        self.assertEqual(established['rotation_status'], STATUS_CONFLICT)
        self.assertEqual(
            [finding['previous_crop_label'] for finding in established['rotation_findings']],
            ['Grünkohl'],
        )
        # The same continuing planting, carried into the next season, keeps one verdict.
        carried = row(perennial.id, season_2027)
        self.assertTrue(carried['carried_over'])
        self.assertEqual(carried['rotation_findings'], established['rotation_findings'])

        following = row(later.id, season_2031)
        self.assertEqual(following['rotation_status'], STATUS_CONFLICT)
        finding = next(
            item for item in following['rotation_findings']
            if item['previous_plan_id'] == perennial.id
        )
        self.assertEqual((finding['year'], finding['earliest_year']), (2029, 2034))

    def test_variety_uses_family_and_break_of_its_general_kultur(self):
        species = CropSpecies.objects.create(name='Kohl Rotation', status=CropSpecies.STATUS_PUBLISHED)
        general = Crop.objects.create(
            name='Kohl', project=self.project, crop_species=species,
            crop_family_id='Brassicaceae', rotation_break_years=5,
        )
        variety = Crop.objects.create(name='Kohl', variety='Rot', project=self.project, crop_species=species)
        self.plan(self.kale, self.bed, date(2025, 4, 1), self.season_2025)
        current = self.plan(variety, self.bed, date(2026, 4, 1), self.season_2026)

        response = self.client.get(f'/openfarmplanner/api/planting-plans/{current.id}/')

        finding = response.data['rotation_findings'][0]
        self.assertEqual(finding['break_years'], 5)
        self.assertEqual(finding['break_source'], BREAK_SOURCE_CROP)
        self.assertEqual(finding['settings_crop_id'], general.id)

    def test_missing_family_and_incomplete_plan_are_info(self):
        self.plan(self.carrot, self.bed, date(2025, 4, 1), self.season_2025)
        no_family = self.plan(self.crop, self.bed, date(2026, 4, 1), self.season_2026)
        without_history = self.plan(self.crop, self.other_bed, date(2026, 4, 1), self.season_2026)
        draft = PlantingPlan.objects.create(crop=self.kale, project=self.project, season=self.season_2026)

        response = self.client.get('/openfarmplanner/api/planting-plans/')

        rows = {item['id']: item for item in response.data['results']}
        self.assertEqual(rows[no_family.id]['rotation_status'], STATUS_INFO)
        self.assertEqual(rows[no_family.id]['rotation_findings'][0]['kind'], KIND_NO_FAMILY)
        self.assertEqual(rows[without_history.id]['rotation_status'], STATUS_OK)
        self.assertEqual(rows[without_history.id]['rotation_findings'][0]['kind'], KIND_NO_HISTORY)
        self.assertEqual(rows[draft.id]['rotation_status'], STATUS_INFO)
        self.assertEqual(rows[draft.id]['rotation_findings'][0]['kind'], 'incomplete')

    def test_accepting_a_conflict_records_user_and_time(self):
        self.plan(self.kale, self.bed, date(2025, 4, 1), self.season_2025)
        current = self.plan(self.broccoli, self.bed, date(2026, 4, 1), self.season_2026)

        response = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{current.id}/',
            {'rotation_conflict_accepted': True},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['rotation_status'], STATUS_ACCEPTED)
        self.assertTrue(response.data['rotation_conflict_accepted'])
        self.assertEqual(response.data['rotation_conflict_accepted_by_user']['id'], self.user.id)
        self.assertIsNotNone(response.data['rotation_conflict_accepted_at'])

    def test_acceptance_is_reset_when_bed_or_dates_change(self):
        self.plan(self.kale, self.bed, date(2025, 4, 1), self.season_2025)
        self.plan(self.kale, self.other_bed, date(2025, 4, 1), self.season_2025)
        current = self.plan(
            self.broccoli, self.bed, date(2026, 4, 1), self.season_2026,
            rotation_conflict_accepted_at=timezone.now(), rotation_conflict_accepted_by=self.user,
        )
        url = f'/openfarmplanner/api/planting-plans/{current.id}/'

        notes_response = self.client.patch(url, {'notes': 'unrelated'}, format='json')
        self.assertEqual(notes_response.data['rotation_status'], STATUS_ACCEPTED)

        moved_response = self.client.patch(url, {'bed': self.other_bed.id}, format='json')
        self.assertEqual(moved_response.status_code, status.HTTP_200_OK)
        self.assertEqual(moved_response.data['rotation_status'], STATUS_CONFLICT)
        self.assertFalse(moved_response.data['rotation_conflict_accepted'])
        self.assertIsNone(moved_response.data['rotation_conflict_accepted_by_user'])

        self.client.patch(url, {'rotation_conflict_accepted': True}, format='json')
        dated_response = self.client.patch(url, {'planting_date': '2026-05-01'}, format='json')
        self.assertEqual(dated_response.data['rotation_status'], STATUS_CONFLICT)

    def test_acceptance_is_reset_when_crop_changes(self):
        current = self.plan(
            self.broccoli, self.bed, date(2026, 4, 1), self.season_2026,
            rotation_conflict_accepted_at=timezone.now(), rotation_conflict_accepted_by=self.user,
        )

        current.crop = self.carrot
        current.save()

        current.refresh_from_db()
        self.assertIsNone(current.rotation_conflict_accepted_at)
        self.assertIsNone(current.rotation_conflict_accepted_by)

    def test_accepting_while_moving_keeps_the_acceptance(self):
        self.plan(self.kale, self.other_bed, date(2025, 4, 1), self.season_2025)
        current = self.plan(self.broccoli, self.bed, date(2026, 4, 1), self.season_2026)

        response = self.client.patch(
            f'/openfarmplanner/api/planting-plans/{current.id}/',
            {'bed': self.other_bed.id, 'rotation_conflict_accepted': True},
            format='json',
        )

        self.assertEqual(response.data['rotation_status'], STATUS_ACCEPTED)

    def test_rotation_check_endpoint_checks_an_unsaved_combination(self):
        self.plan(self.kale, self.bed, date(2025, 4, 1), self.season_2025)

        response = self.client.get('/openfarmplanner/api/planting-plans/rotation-check/', {
            'crop_id': self.broccoli.id, 'bed_id': self.bed.id, 'planting_date': '2026-04-01',
        })

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['status'], STATUS_CONFLICT)
        self.assertEqual(response.data['bed_history'][0]['crop_label'], 'Grünkohl')

    def rotation_check(self, **params) -> dict:
        response = self.client.get(
            '/openfarmplanner/api/planting-plans/rotation-check/',
            {'crop_id': self.broccoli.id, 'bed_id': self.bed.id, **params},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return response.data

    def saved_status(self, plan: PlantingPlan) -> str:
        return self.client.get(
            f'/openfarmplanner/api/planting-plans/{plan.id}/',
        ).data['rotation_status']

    def test_concurrent_plans_match_in_live_check_saved_plan_and_suggestions(self):
        # Kale: harvest 30 June to 30 July; firm until 13 July (14 days' gap).
        kale = self.plan(self.kale, self.bed, date(2026, 4, 1), self.season_2026)
        cases = (('2026-07-13', STATUS_OK), ('2026-07-14', STATUS_CONFLICT))
        for start, expected in cases:
            with self.subTest(start=start):
                self.assertEqual(self.rotation_check(planting_date=start)['status'], expected)
                options = self.client.get(
                    '/openfarmplanner/api/planting-plans/bed-suggestions/',
                    {'crop_id': self.broccoli.id, 'planting_date': start},
                ).data['results']
                row = next(row for row in options if row['bed_id'] == self.bed.id)
                self.assertEqual(row['status'], expected)
                saved = self.plan(
                    self.broccoli, self.bed, date.fromisoformat(start), self.season_2026,
                )
                self.assertEqual(self.saved_status(saved), expected)
                self.assertEqual(self.saved_status(kale), expected)
                saved.delete()

    def test_project_without_succession_treats_the_harvest_phase_as_concurrent(self):
        self.plan(self.kale, self.bed, date(2026, 4, 1), self.season_2026)
        self.project.allow_succession_during_harvest = False
        self.project.save(update_fields=['allow_succession_during_harvest'])

        self.assertEqual(self.rotation_check(planting_date='2026-07-14')['status'], STATUS_OK)
        self.assertEqual(self.rotation_check(planting_date='2026-09-14')['status'], STATUS_CONFLICT)

    def test_live_check_uses_the_edited_plans_own_harvest_start_and_removal_date(self):
        # Broccoli from 1 March is firm until 23 May by its crop's timing.
        early = self.plan(
            self.broccoli, self.bed, date(2026, 3, 1), self.season_2026,
            harvest_date=date(2026, 4, 1), harvest_date_is_explicit=True,
            harvest_end_date=date(2026, 6, 30), harvest_end_date_is_explicit=True,
        )
        self.plan(self.kale, self.bed, date(2026, 5, 1), self.season_2026)
        params = {
            'planting_date': '2026-03-01', 'end_date': '2026-06-30', 'exclude_plan_id': early.id,
        }
        self.assertEqual(self.saved_status(early), STATUS_CONFLICT)
        self.assertEqual(self.rotation_check(**params)['status'], STATUS_CONFLICT)

        # A removal date keeps an annual plan firm until that day.
        early.clearing_date = date(2026, 6, 30)
        early.save()
        self.assertEqual(self.saved_status(early), STATUS_OK)
        self.assertEqual(self.rotation_check(**params)['status'], STATUS_OK)

    def test_season_copy_of_concurrent_plans_reports_only_the_earlier_season(self):
        target = Season.objects.create(
            project=self.project, start_date=date(2030, 1, 1), end_date=date(2030, 12, 31),
        )
        for crop in (self.kale, self.broccoli):
            self.plan(crop, self.bed, date(2025, 4, 1), self.season_2025)

        preview = self.client.get(
            f'/openfarmplanner/api/seasons/{target.id}/copy-preview/',
            {'source_season_id': self.season_2025.id},
        )

        self.assertEqual(preview.data['total'], 2)
        self.assertEqual(preview.data['conflict_count'], 0)

    def test_rotation_check_endpoint_validates_parameters(self):
        response = self.client.get('/openfarmplanner/api/planting-plans/rotation-check/', {
            'crop_id': 'x', 'planting_date': '2026-04-01',
        })

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_bed_suggestions_list_every_bed_with_rotation_and_capacity(self):
        full_bed = Bed.objects.create(name='Belegt', field=self.field, area_sqm=5, project=self.project)
        blocker = self.plan(self.carrot, full_bed, date(2026, 3, 1), self.season_2026)
        self.plan(self.kale, self.bed, date(2025, 4, 1), self.season_2025)
        self.plan(self.carrot, self.other_bed, date(2025, 4, 1), self.season_2025)

        response = self.client.get('/openfarmplanner/api/planting-plans/bed-suggestions/', {
            'crop_id': self.broccoli.id, 'planting_date': '2026-04-01', 'area_sqm': '4',
        })

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data['count'], 3)
        self.assertEqual(response.data['available_count'], 2)
        self.assertEqual(response.data['start_date'], '2026-04-01')
        bed_ids = [row['bed_id'] for row in response.data['results']]
        # ok first, then the conflict, then the bed without room.
        self.assertEqual(bed_ids, [self.other_bed.id, self.bed.id, full_bed.id])
        by_bed = {row['bed_id']: row for row in response.data['results']}
        self.assertEqual(by_bed[self.other_bed.id]['category'], 'good')
        self.assertEqual(by_bed[self.bed.id]['category'], 'conflict')
        self.assertEqual(by_bed[self.bed.id]['findings'][0]['previous_family_key'], 'Brassicaceae')
        self.assertEqual(by_bed[self.bed.id]['location_id'], self.location.id)
        self.assertEqual(by_bed[self.bed.id]['field_id'], self.field.id)
        full = by_bed[full_bed.id]
        self.assertFalse(full['has_enough_area'])
        self.assertEqual(full['free_area_sqm'], 0.0)
        self.assertEqual(full['bed_area_sqm'], 5.0)
        self.assertEqual(full['blocking_plan']['plan_id'], blocker.id)
        self.assertEqual(full['blocking_plan']['crop_label'], 'Karotte')
        # The blocker frees its area after its firm stage, the default 14 days
        # after its harvest start (farm/services/bed_capacity.py).
        self.assertEqual(
            full['blocking_plan']['end_date'], (blocker.harvest_date + timedelta(days=13)).isoformat(),
        )

    def test_bed_suggestions_skip_the_area_check_without_an_area(self):
        full_bed = Bed.objects.create(name='Belegt', field=self.field, area_sqm=5, project=self.project)
        self.plan(self.carrot, full_bed, date(2026, 3, 1), self.season_2026)

        response = self.client.get('/openfarmplanner/api/planting-plans/bed-suggestions/', {
            'crop_id': self.broccoli.id, 'planting_date': '2026-04-01',
        })

        self.assertEqual(response.data['available_count'], response.data['count'])

    def test_bed_suggestions_never_count_the_edited_plan(self):
        edited = self.plan(self.carrot, self.other_bed, date(2026, 4, 1), self.season_2026)

        response = self.client.get('/openfarmplanner/api/planting-plans/bed-suggestions/', {
            'crop_id': self.carrot.id, 'planting_date': '2026-04-01', 'area_sqm': '10',
            'exclude_plan_id': edited.id,
        })

        row = next(row for row in response.data['results'] if row['bed_id'] == self.other_bed.id)
        self.assertTrue(row['has_enough_area'])
        self.assertFalse(row['is_partially_occupied'])

    def test_bed_suggestions_rank_longest_family_break_first(self):
        third_bed = Bed.objects.create(name='Beet 3', field=self.field, area_sqm=10, project=self.project)
        self.plan(self.carrot, self.bed, date(2021, 4, 1), self.season_2025)
        self.plan(self.carrot, self.other_bed, date(2022, 4, 1), self.season_2025)
        self.plan(self.kale, third_bed, date(2025, 4, 1), self.season_2025)

        response = self.client.get('/openfarmplanner/api/planting-plans/bed-suggestions/', {
            'crop_id': self.carrot.id, 'planting_date': '2026-04-01',
        })

        bed_ids = [row['bed_id'] for row in response.data['results']]
        # Never on the bed (Beet 3) ranks like "longest ago", then 2021, then 2022.
        self.assertEqual(bed_ids, [third_bed.id, self.bed.id, self.other_bed.id])

    def test_bed_suggestions_validate_the_area(self):
        response = self.client.get('/openfarmplanner/api/planting-plans/bed-suggestions/', {
            'crop_id': self.broccoli.id, 'planting_date': '2026-04-01', 'area_sqm': 'x',
        })

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_bed_history_carries_the_family_key(self):
        self.plan(self.kale, self.bed, date(2025, 4, 1), self.season_2025)

        response = self.client.get('/openfarmplanner/api/planting-plans/rotation-check/', {
            'crop_id': self.broccoli.id, 'bed_id': self.bed.id, 'planting_date': '2026-04-01',
        })

        self.assertEqual(response.data['bed_history'][0]['family_key'], 'Brassicaceae')

    def test_season_copy_preview_and_conflict_modes(self):
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        self.plan(self.kale, self.bed, date(2026, 4, 1), self.season_2026)
        self.plan(self.carrot, self.other_bed, date(2026, 4, 1), self.season_2026)
        url = f'/openfarmplanner/api/seasons/{target.id}/'

        preview = self.client.get(f'{url}copy-preview/', {'source_season_id': self.season_2026.id})

        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertEqual(preview.data['total'], 2)
        self.assertEqual(preview.data['conflict_count'], 2)
        self.assertEqual(preview.data['conflict_free_count'], 0)
        self.assertEqual(preview.data['items'][0]['status'], STATUS_CONFLICT)

        response = self.client.post(
            f'{url}copy-from/',
            {'source_season_id': self.season_2026.id, 'rotation_conflicts': 'without_bed'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        copies = PlantingPlan.objects.filter(season=target)
        self.assertEqual(copies.count(), 2)
        self.assertTrue(all(copy.bed_id is None for copy in copies))

    def test_historical_season_copy_can_skip_crop_family_conflicts(self):
        target = Season.objects.create(
            project=self.project, start_date=date(2028, 1, 1), end_date=date(2028, 12, 31),
        )
        self.plan(self.kale, self.bed, date(2026, 4, 1), self.season_2026)
        unchecked = self.plan(self.crop, self.other_bed, date(2026, 4, 1), self.season_2026)
        url = f'/openfarmplanner/api/seasons/{target.id}/'

        preview = self.client.get(f'{url}copy-preview/', {'source_season_id': self.season_2026.id})
        self.assertEqual(preview.status_code, status.HTTP_200_OK)
        self.assertFalse(preview.data['is_preceding_source'])
        self.assertEqual(preview.data['conflict_count'], 1)

        response = self.client.post(
            f'{url}copy-from/',
            {'source_season_id': self.season_2026.id, 'rotation_conflicts': 'skip'},
            format='json',
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        copy = PlantingPlan.objects.get(season=target)
        self.assertEqual(copy.crop_id, unchecked.crop_id)
        self.assertEqual(copy.bed_id, self.other_bed.id)

    def test_season_copy_keeps_conflicts_by_default(self):
        target = Season.objects.create(
            project=self.project, start_date=date(2027, 1, 1), end_date=date(2027, 12, 31),
        )
        self.plan(self.kale, self.bed, date(2026, 4, 1), self.season_2026)

        self.client.post(
            f'/openfarmplanner/api/seasons/{target.id}/copy-from/',
            {'source_season_id': self.season_2026.id},
            format='json',
        )

        self.assertEqual(PlantingPlan.objects.get(season=target).bed_id, self.bed.id)

    def test_new_family_unknown_break_is_not_zero_and_respects_crop_override(self):
        nz_spinach = Crop.objects.create(
            project=self.project,
            name='Neuseeländer Spinat',
            crop_family_id='Aizoaceae',
            rotation_break_years=None,
            growth_duration_days=60,
            harvest_duration_days=30,
        )
        self.plan(nz_spinach, self.bed, date(2025, 5, 1), self.season_2025)
        check_url = '/openfarmplanner/api/planting-plans/rotation-check/'
        params = {
            'crop_id': nz_spinach.id,
            'bed_id': self.bed.id,
            'planting_date': '2026-05-01',
        }

        unknown_resp = self.client.get(check_url, params)
        self.assertEqual(unknown_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(unknown_resp.data['status'], STATUS_INFO)
        self.assertEqual([f['kind'] for f in unknown_resp.data['findings']], [KIND_NO_BREAK])

        nz_spinach.rotation_break_years = 0
        nz_spinach.save(update_fields=['rotation_break_years'])
        zero_resp = self.client.get(check_url, params)
        self.assertEqual(zero_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(zero_resp.data['status'], STATUS_OK)

        nz_spinach.rotation_break_years = 3
        nz_spinach.save(update_fields=['rotation_break_years'])
        override_resp = self.client.get(check_url, params)
        self.assertEqual(override_resp.status_code, status.HTTP_200_OK)
        self.assertEqual(override_resp.data['status'], STATUS_CONFLICT)
        self.assertEqual(override_resp.data['findings'][0]['break_years'], 3)
        self.assertEqual(override_resp.data['findings'][0]['break_source'], BREAK_SOURCE_CROP)

