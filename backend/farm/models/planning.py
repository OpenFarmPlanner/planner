"""Planning: planting plans and tasks."""

from collections.abc import Iterable
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models
from django.db.models import Q
from django.db.models.functions import Coalesce

from farm.harvest_window import validate_month_day
from farm.measurements import AREA_PLACES, LENGTH_PLACES

from .base import TimestampedModel
from .crops import Crop, CropGrowingMethod
from .measurement_fields import MeasurementDecimalField
from .projects import Project
from .seasons import Season
from .structure import Bed, Field, Location


class PlantingPlanQuerySet(models.QuerySet):
    """Keeps the stored operational schedule current for writes that skip ``save()``."""

    def bulk_create(
        self, objs: Iterable['PlantingPlan'], *args: Any, **kwargs: Any,
    ) -> list['PlantingPlan']:
        from farm.services.operational_dates import refresh_operational_dates

        objs = list(objs)
        for obj in objs:
            if obj._state.adding and getattr(obj, '_planning_type_from_crop', False):
                obj.initialize_planning_type()
        refresh_operational_dates(objs)
        return super().bulk_create(objs, *args, **kwargs)

    def bulk_update(
        self, objs: Iterable['PlantingPlan'], fields: Iterable[str], *args: Any, **kwargs: Any,
    ) -> int:
        from farm.services.operational_dates import (
            OPERATIONAL_DATE_FIELDS,
            OPERATIONAL_SOURCE_FIELDS,
            refresh_operational_dates,
        )

        objs, fields = list(objs), list(fields)
        if OPERATIONAL_SOURCE_FIELDS.intersection(fields):
            refresh_operational_dates(objs)
            fields += [field for field in OPERATIONAL_DATE_FIELDS if field not in fields]
        return super().bulk_update(objs, fields, *args, **kwargs)

    def update(self, **kwargs: Any) -> int:
        from farm.services.operational_dates import (
            OPERATIONAL_SOURCE_FIELDS,
            refresh_stored_operational_dates,
        )

        if not OPERATIONAL_SOURCE_FIELDS.intersection(kwargs):
            return super().update(**kwargs)
        plan_ids = list(self.values_list('pk', flat=True))
        count = super().update(**kwargs)
        refresh_stored_operational_dates(plan_ids)
        return count


class PlantingPlan(TimestampedModel):
    """A planting schedule for a bed area or individual plants in one growing area."""
    PLACEMENT_AREA = 'area'
    PLACEMENT_BED = 'individual_bed'
    PLACEMENT_PARCEL = 'individual_parcel'
    PLACEMENT_SITE = 'individual_site'
    PLACEMENT_MODES = (PLACEMENT_AREA, PLACEMENT_BED, PLACEMENT_PARCEL, PLACEMENT_SITE)
    ACTUAL_DATE_FIELDS = frozenset({
        'actual_propagation_start_date', 'actual_sowing_date', 'actual_transplanting_date',
        'actual_harvest_start_date', 'recorded_harvest_end_date',
    })
    # Plan-only cultivation type: planted out from bought-in young plants, so
    # there is no own propagation (Anzucht) and no seed demand. A crop never
    # lists it in its own `cultivation_types`; it is selectable whenever the
    # crop allows 'pre_cultivation' (transplanting).
    CULTIVATION_TYPE_PURCHASED_TRANSPLANT = 'purchased_transplant'
    PLANNING_TYPE_SINGLE_CYCLE = Crop.PLANNING_TYPE_SINGLE_CYCLE
    PLANNING_TYPE_PERENNIAL = Crop.PLANNING_TYPE_PERENNIAL
    CULTIVATION_TYPE_CHOICES = [
        *Crop.CULTIVATION_TYPE_CHOICES,
        # Pflanzung mit gekauften Pflanzen
        (CULTIVATION_TYPE_PURCHASED_TRANSPLANT, 'Transplant with bought-in plants'),
    ]

    crop = models.ForeignKey(
        Crop,
        on_delete=models.CASCADE,
        related_name='planting_plans',
        null=True,
        blank=True,
        help_text="Optional until the plan is fully filled in — a plan can be saved as a draft before a crop is chosen, as long as a bed is chosen instead.",
    )
    # RESTRICT: a used growing area is retired, never deleted together with
    # its plans; a whole-project deletion still cascades through (#1634).
    bed = models.ForeignKey(
        Bed,
        on_delete=models.RESTRICT,
        related_name='planting_plans',
        null=True,
        blank=True,
        help_text="Optional until the plan is fully filled in — a plan can be saved as a draft before a bed is chosen.",
    )
    parcel = models.ForeignKey(
        Field, on_delete=models.RESTRICT, related_name='individual_planting_plans',
        null=True, blank=True,
        help_text='Direct parcel assignment for individual plants.',
    )
    site = models.ForeignKey(
        Location, on_delete=models.RESTRICT, related_name='individual_planting_plans',
        null=True, blank=True,
        help_text='Direct location assignment for individual plants.',
    )
    direct_area = models.BooleanField(
        default=False,
        help_text=(
            'A direct parcel or location plan with an area allocation instead of individual plants.'
        ),
    )
    individual_bed = models.BooleanField(default=False)
    individual_count = models.PositiveIntegerField(
        null=True, blank=True,
        help_text='Exact total including unpositioned plants. Null counts the stems.',
    )
    individual_positions = models.JSONField(
        default=list, blank=True,
        help_text='Stem IDs and coordinates in metres relative to the assigned growing area.',
    )
    estimated_canopy_diameter_m = MeasurementDecimalField(
        max_digits=11, decimal_places=LENGTH_PLACES, metric_places=2, null=True, blank=True,
        validators=[MinValueValidator(Decimal('0.01'))],
        help_text='Optional estimated canopy diameter in metres for each plant in this plan.',
    )
    cultivation_type = models.CharField(
        max_length=30,
        choices=CULTIVATION_TYPE_CHOICES,
        blank=True,
        help_text=(
            "Cultivation type used for this plan: direct sowing, transplanting "
            "from own propagation, or transplanting bought-in young plants"
        ),
    )
    growing_method = models.ForeignKey(
        CropGrowingMethod,
        on_delete=models.SET_NULL,
        related_name='planting_plans',
        null=True,
        blank=True,
        help_text=(
            "Growing method of the plan's crop (or of its general Kultur) whose windows, "
            "durations and spacing the plan uses (#2912); empty uses the crop's own values."
        ),
    )
    planning_type = models.CharField(
        max_length=20, choices=Crop.PLANNING_TYPE_CHOICES, default=Crop.PLANNING_TYPE_SINGLE_CYCLE,
        help_text=(
            "How this plan is planned: single_cycle (one continuous cultivation cycle) or "
            "perennial (a planting kept for years with a yearly harvest). Initialized from the "
            "crop's default planning type; later crop changes never rewrite it."
        ),
    )
    planting_date = models.DateField(
        null=True,
        blank=True,
        help_text="Optional until the plan is fully filled in — a plan can be saved as a draft before a date is chosen.",
    )
    # Extra planned activities can be independent of the bed-start date.
    planned_propagation_start_date = models.DateField(null=True, blank=True)
    planned_sowing_date = models.DateField(null=True, blank=True)
    harvest_date = models.DateField(
        blank=True,
        null=True,
        help_text="Harvest start date (Erntebeginn)",
    )
    harvest_end_date = models.DateField(
        blank=True,
        null=True,
        help_text="Harvest end date (Ernteende)",
    )
    clearing_date = models.DateField(
        null=True, blank=True,
        help_text='Last day the planting occupies its growing area (set for perennial plans).',
    )
    harvest_window_overrides = models.JSONField(
        default=dict, blank=True, editable=False,
        help_text='Absolute planned harvest ranges keyed by the recurring window start year.',
    )
    harvest_occurrence_actuals = models.JSONField(
        default=dict, blank=True, editable=False,
        help_text='Recorded harvest dates by occurrence year and any legacy date binding.',
    )
    harvest_date_is_explicit = models.BooleanField(default=False, editable=False)
    harvest_end_date_is_explicit = models.BooleanField(default=False, editable=False)
    actual_propagation_start_date = models.DateField(null=True, blank=True)
    actual_sowing_date = models.DateField(null=True, blank=True)
    actual_transplanting_date = models.DateField(null=True, blank=True)
    actual_harvest_start_date = models.DateField(null=True, blank=True)
    # The API already uses actual_harvest_end_date for a calculated succession boundary.
    recorded_harvest_end_date = models.DateField(null=True, blank=True)
    # Derived on every write (farm/services/operational_dates.py, #2371).
    operational_start_date = models.DateField(
        null=True, blank=True, editable=False,
        help_text='Recorded field establishment, otherwise the planned planting date.',
    )
    operational_harvest_start_date = models.DateField(
        null=True, blank=True, editable=False,
        help_text='Recorded or estimated harvest start following the operational start.',
    )
    operational_harvest_end_date = models.DateField(
        null=True, blank=True, editable=False,
        help_text='Recorded or estimated harvest end following the operational start.',
    )
    quantity = models.IntegerField(null=True, blank=True, help_text="Number of plants or seeds")
    area_usage_sqm = MeasurementDecimalField(
        max_digits=18,
        decimal_places=AREA_PLACES,
        metric_places=2,
        null=True, 
        blank=True,
        help_text="Area in square meters used by this planting plan"
    )
    # Optional explicit rows (#961). Null keeps the area-based estimate; the
    # recorded area allocation stays the basis of per-area figures either way.
    row_count = models.PositiveSmallIntegerField(
        null=True, blank=True, validators=[MinValueValidator(1)],
        help_text='Number of planting rows in the bed for this plan; null estimates from the area.',
    )
    # As fine as the spacing, so a generated layout's plants × in-row spacing is exact (#1582).
    row_length_m = MeasurementDecimalField(
        max_digits=11, decimal_places=LENGTH_PLACES, metric_places=3, null=True, blank=True,
        validators=[MinValueValidator(Decimal('0.001'))],
        help_text='Planned length of each row in metres.',
    )
    row_spacing_m = MeasurementDecimalField(
        max_digits=9, decimal_places=LENGTH_PLACES, metric_places=3, null=True, blank=True,
        validators=[MinValueValidator(Decimal('0.001'))],
        help_text='Distance between the rows in metres for this plan; null uses the crop value.',
    )
    in_row_spacing_m = MeasurementDecimalField(
        max_digits=9, decimal_places=LENGTH_PLACES, metric_places=3, null=True, blank=True,
        validators=[MinValueValidator(Decimal('0.001'))],
        help_text=(
            'Distance between plants within a row in metres for this plan; '
            'null uses the crop value.'
        ),
    )
    row_plant_count = models.PositiveIntegerField(
        null=True, blank=True, validators=[MinValueValidator(1)],
        help_text=(
            'Optional fixed total plant count for explicit rows; '
            'null calculates from rows × floor(row length / in-row spacing).'
        ),
    )
    row_area_is_explicit = models.BooleanField(
        default=False,
        null=True,
        blank=True,
        help_text=(
            'True when the occupied area of an explicit row plan was entered on purpose '
            'rather than following the rows; null/false keeps the mismatch notice (#3355).'
        ),
    )
    # Optional graphical placement in the bed (#1582); farm/services/plant_layouts.py.
    layout = models.JSONField(
        default=dict, blank=True,
        help_text=(
            'Optional placement in the bed: kind (area or rows), a rectangle in metres in the '
            'bed frame (x_m and width_m across the width, y_m and length_m along the length), '
            'and for rows their direction and the margin to the edge. Empty when unplaced.'
        ),
    )
    parcel_rotation_basis = models.JSONField(
        default=dict, blank=True, editable=False,
        help_text='Reference areas and last applied areas in square metres for parcel rotation.',
    )
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='created_planting_plans',
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='updated_planting_plans',
    )
    rotation_conflict_accepted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='accepted_rotation_conflict_planting_plans',
        help_text='User who consciously accepted a crop rotation conflict for this plan.',
    )
    rotation_conflict_accepted_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text=(
            'When a crop rotation conflict was consciously accepted. Cleared automatically '
            'when the crop, bed or dates change, so the plan is checked again.'
        ),
    )
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='planting_plans')
    objects = PlantingPlanQuerySet.as_manager()
    season = models.ForeignKey(
        Season,
        on_delete=models.CASCADE,
        related_name='planting_plans',
        null=True,
        blank=True,
        help_text="Season this planting plan is scheduled in. Nullable only until a project's first season setup runs.",
    )
    copied_from_plan_id = models.PositiveBigIntegerField(
        null=True, blank=True, editable=False,
        help_text='Source plan identity, retained while the original is deleted or unavailable.',
    )

    # Changing any of these moves the plan in the crop rotation, so a
    # previously accepted rotation conflict no longer describes it.
    ROTATION_RELEVANT_FIELDS = (
        'crop_id', 'bed_id', 'planting_date', 'harvest_date', 'harvest_end_date', 'clearing_date',
        'planning_type',
    )

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        # Rows loaded from the database arrive positionally; a new plan built
        # without a planning type starts with its crop's default on first save.
        self._planning_type_from_crop = not args and 'planning_type' not in kwargs
        super().__init__(*args, **kwargs)

    def initialize_planning_type(self, general_crop_index: dict[int, Crop] | None = None) -> None:
        """Set a new plan's planning type from its crop's effective default (#2395)."""
        from farm.services.planning_type import resolve_crop_planning_type

        self.planning_type = resolve_crop_planning_type(self.crop, general_crop_index)
        self._planning_type_from_crop = False

    @property
    def is_perennial_planting(self) -> bool:
        """Whether this plan is planned as a perennial planting (stored, never derived)."""
        return self.planning_type == self.PLANNING_TYPE_PERENNIAL

    @property
    def rotation_conflict_accepted(self) -> bool:
        """Whether a crop rotation conflict was consciously accepted for this plan."""
        return self.rotation_conflict_accepted_at is not None

    def _effective_crop_days(
        self,
        field: str,
        general_crop_index: dict[int, Crop] | None = None,
    ) -> int | None:
        """A crop timing value: the chosen growing method's, else the Sorte -> Kultur fallback.

        Imported here rather than at module level: the resolver lives in the
        services layer and imports `farm.models`, so a top-level import would
        close the cycle.
        """
        from farm.services.growing_methods import resolve_plan_crop_field

        return resolve_plan_crop_field(self, field, general_crop_index)

    def calculate_effective_harvest_dates(
        self,
        general_crop_index: dict[int, Crop] | None = None,
    ) -> tuple[date | None, date | None]:
        """Return harvest dates from planting date and effective crop timing."""
        if not self.planting_date:
            return None, None
        return self.harvest_dates_from(self.planting_date, general_crop_index)

    def harvest_end_from(
        self,
        harvest_start: date | None,
        general_crop_index: dict[int, Crop] | None = None,
    ) -> date | None:
        """Return harvest end from ``harvest_start`` using effective crop timing."""
        if harvest_start is None or not self.crop:
            return None
        harvest_duration_days = self._effective_crop_days(
            'harvest_duration_days',
            general_crop_index,
        )
        if harvest_duration_days is None:
            return None
        try:
            return harvest_start + timedelta(days=harvest_duration_days)
        except OverflowError:
            return None

    def harvest_dates_from(
        self,
        start: date,
        general_crop_index: dict[int, Crop] | None = None,
    ) -> tuple[date | None, date | None]:
        """Return harvest dates for a field start on ``start`` from effective crop timing."""
        if not self.crop:
            return None, None

        growth_duration_days = self._effective_crop_days(
            'growth_duration_days',
            general_crop_index,
        )
        if growth_duration_days is None:
            return None, None

        # A date outside the supported range reads as unknown, like the
        # timing-window check: an oversized stored duration must not fail the
        # request (#1252).
        try:
            harvest_date = start + timedelta(days=growth_duration_days)
        except OverflowError:
            return None, None
        return harvest_date, self.harvest_end_from(harvest_date, general_crop_index)

    def planned_harvest_dates(
        self, general_crop_index: dict[int, Crop] | None = None,
    ) -> tuple[date | None, date | None]:
        """Return planned harvest dates, including independent dates set by a copy."""
        start, end = self.calculate_effective_harvest_dates(general_crop_index)
        if start is not None or self.harvest_date_is_explicit:
            start = self.harvest_date or start
        if self.harvest_date_is_explicit and not self.is_perennial_planting:
            end = self.harvest_end_from(start, general_crop_index)
        if end is not None or self.harvest_end_date_is_explicit:
            end = self.harvest_end_date or end
        return start, end

    def suggested_clearing_date(
        self, general_crop_index: dict[int, Crop] | None = None,
    ) -> date | None:
        """A planting anniversary, clamped to the last day of February if needed."""
        from farm.services.operational_dates import recorded_field_start
        from farm.services.seasons import add_months

        planted = self.planting_date or recorded_field_start(self, general_crop_index)
        if planted is None:
            return None
        years = self._effective_crop_days('standing_time_years', general_crop_index)
        if not years or planted.year + years > date.max.year:
            return None
        return add_months(planted, years * 12)

    @staticmethod
    def occupancy_end_expression() -> Coalesce:
        """The inclusive last day of a plan's occupancy for queryset filtering."""
        return Coalesce(
            'clearing_date', 'operational_harvest_end_date', 'operational_harvest_start_date',
            'operational_start_date',
        )

    @staticmethod
    def assigned_growing_area() -> Q:
        return Q(bed__isnull=False) | Q(parcel__isnull=False) | Q(site__isnull=False)

    @property
    def growing_area_assigned(self) -> bool:
        return self.bed_id is not None or self.parcel_id is not None or self.site_id is not None

    @staticmethod
    def individual_placements() -> Q:
        return Q(direct_area=False) & (
            Q(individual_bed=True) | Q(parcel__isnull=False) | Q(site__isnull=False)
        )

    @property
    def is_individual(self) -> bool:
        return not self.direct_area and (
            self.individual_bed or self.parcel_id is not None or self.site_id is not None
        )

    @property
    def placement_mode(self) -> str:
        if self.direct_area:
            return self.PLACEMENT_AREA
        if self.individual_bed:
            return self.PLACEMENT_BED
        if self.site_id is not None:
            return self.PLACEMENT_SITE
        return self.PLACEMENT_PARCEL if self.parcel_id is not None else self.PLACEMENT_AREA

    @property
    def placement_parent(self) -> Bed | Field | Location | None:
        return self.bed if self.individual_bed else self.parcel or self.site

    @property
    def crop_layout_parent(self) -> Bed | Field | Location | None:
        if self.is_individual:
            return None
        return self.bed or self.parcel or self.site

    @property
    def individual_total(self) -> int:
        if self.individual_count is not None:
            return self.individual_count
        return len(self.individual_positions)

    @property
    def growing_area_parcel(self) -> Field | None:
        if self.parcel_id is not None:
            return self.parcel
        return self.bed.field if self.bed_id is not None else None

    @property
    def growing_area_location(self) -> Location | None:
        if self.site_id is not None:
            return self.site
        parcel = self.growing_area_parcel
        return parcel.location if parcel else None

    @property
    def occupancy_end_date(self) -> date | None:
        return (
            self.clearing_date or self.operational_harvest_end_date
            or self.operational_harvest_start_date or self.operational_start_date
        )

    def apply_operational_dates(
        self, general_crop_index: dict[int, Crop] | None = None,
    ) -> list[str]:
        """Recompute the stored operational schedule; return the fields that changed."""
        from farm.services.operational_dates import OPERATIONAL_DATE_FIELDS, operational_dates

        values = operational_dates(self, general_crop_index)
        changed = [
            field for field, value in zip(OPERATIONAL_DATE_FIELDS, values, strict=True)
            if getattr(self, field) != value
        ]
        for field, value in zip(OPERATIONAL_DATE_FIELDS, values, strict=True):
            setattr(self, field, value)
        return changed

    def _get_active_period(self) -> tuple[date, date] | None:
        """Return inclusive active period used for overlap validations."""
        if self.planting_date is None:
            return None

        active_start = self.planting_date
        active_end = self.clearing_date or self.harvest_end_date

        if active_end is None and self.crop_id:
            _, active_end = self.planned_harvest_dates()

        if active_end is None:
            return None

        return active_start, active_end

    def clean(self) -> None:
        """Run default model validation."""
        super().clean()


    def save(self, *args: Any, **kwargs: Any) -> None:
        """Save the plan and auto-calculate harvest dates if needed."""
        update_fields = set(kwargs.get('update_fields') or ())
        execution_fields = self.ACTUAL_DATE_FIELDS | {'harvest_occurrence_actuals'}
        if update_fields & execution_fields and (
            update_fields <= execution_fields | {'updated_by', 'updated_at'}
        ):
            self._store_operational_dates(kwargs)
            super().save(*args, **kwargs)
            return

        if self._state.adding and getattr(self, '_planning_type_from_crop', False):
            self.initialize_planning_type()

        # Detect changes of what the harvest dates are calculated from.
        should_recalculate = False
        prev: PlantingPlan | None = None

        if self.pk:
            # Existing instance - compare with the stored plan.
            try:
                prev = PlantingPlan.objects.get(pk=self.pk)
                if (
                    prev.planting_date != self.planting_date or prev.crop_id != self.crop_id
                    or prev.planning_type != self.planning_type
                    or prev.growing_method_id != self.growing_method_id
                    or prev.cultivation_type != self.cultivation_type
                ):
                    should_recalculate = True
            except PlantingPlan.DoesNotExist:
                # Should not happen, but treat as new instance.
                should_recalculate = True
        else:
            # New instance - always calculate.
            should_recalculate = True

        if should_recalculate and self.planting_date and self.crop:
            self.recalculate_harvest_dates()
        self._store_operational_dates(kwargs)

        if prev is not None:
            self._reset_rotation_acceptance_if_moved(prev, kwargs)

        super().save(*args, **kwargs)

    def _store_operational_dates(self, save_kwargs: dict[str, Any]) -> None:
        from farm.services.operational_dates import OPERATIONAL_SOURCE_FIELDS

        update_fields = save_kwargs.get('update_fields')
        if update_fields is not None and not OPERATIONAL_SOURCE_FIELDS.intersection(update_fields):
            return
        changed = self.apply_operational_dates()
        if update_fields is not None and changed:
            save_kwargs['update_fields'] = set(update_fields) | set(changed)

    def _reset_rotation_acceptance_if_moved(self, prev: 'PlantingPlan', save_kwargs: dict[str, Any]) -> None:
        """Drop a stored rotation-conflict acceptance once the plan moved.

        An acceptance granted in this very save (a new timestamp) is kept, so
        a user can change the bed and accept the resulting conflict at once.
        """
        if prev.rotation_conflict_accepted_at is None:
            return
        if self.rotation_conflict_accepted_at != prev.rotation_conflict_accepted_at:
            return
        moved = any(
            getattr(prev, field) != getattr(self, field)
            for field in self.ROTATION_RELEVANT_FIELDS
        )
        if not moved:
            return
        self.rotation_conflict_accepted_at = None
        self.rotation_conflict_accepted_by = None
        update_fields = save_kwargs.get('update_fields')
        if update_fields is not None:
            save_kwargs['update_fields'] = set(update_fields) | {
                'rotation_conflict_accepted_at',
                'rotation_conflict_accepted_by',
            }

    def recalculate_harvest_dates(
        self, general_crop_index: dict[int, Crop] | None = None,
    ) -> None:
        """Calculate stored harvest dates from the crop's effective timing.

        "Effective" means a Sorte without its own duration uses the one from its
        general Kultur (see farm/services/crop_inheritance.py). The dates stay a
        write-time snapshot: they are recomputed when the plan is saved, when
        effective crop or growing-method timing changes, or when a crop save
        changes which general Kultur a Sorte inherits from.
        """
        start, end = self.calculate_effective_harvest_dates(general_crop_index)
        if not self.harvest_date_is_explicit:
            self.harvest_date = start
        elif not self.is_perennial_planting:
            end = self.harvest_end_from(self.harvest_date, general_crop_index)
        if not self.harvest_end_date_is_explicit:
            self.harvest_end_date = end

    def __str__(self) -> str:
        """Return a string combining crop, bed, and planting date."""
        crop_label = self.crop.name if self.crop else '–'
        area = self.bed or self.parcel or self.site
        area_label = area.name if area else '–'
        date_label = self.planting_date or '–'
        return f"{crop_label} in {area_label} - {date_label}"

    class Meta:
        ordering = ['-planting_date']
        base_manager_name = 'objects'
        constraints = [
            models.CheckConstraint(
                condition=Q(parcel__isnull=True) | Q(
                    bed__isnull=True, crop__isnull=False, quantity__isnull=True,
                ) & (Q(direct_area=True) | Q(area_usage_sqm__isnull=True)),
                name='individual_plant_plan_has_crop_without_bed_area_or_quantity',
            ),
            models.CheckConstraint(
                condition=Q(individual_bed=False) | Q(
                    bed__isnull=False, parcel__isnull=True, crop__isnull=False,
                    area_usage_sqm__isnull=True, quantity__isnull=True,
                ),
                name='individual_bed_plan_has_parent_crop_without_area_or_quantity',
            ),
            models.CheckConstraint(
                condition=Q(site__isnull=True) | Q(
                    bed__isnull=True, parcel__isnull=True, individual_bed=False, crop__isnull=False,
                    quantity__isnull=True,
                ) & (Q(direct_area=True) | Q(area_usage_sqm__isnull=True)),
                name='individual_site_plan_has_one_parent_and_crop',
            ),
            models.CheckConstraint(
                condition=Q(individual_count__isnull=True) | (
                    Q(individual_count__gte=0, direct_area=False)
                    & (Q(individual_bed=True) | Q(parcel__isnull=False) | Q(site__isnull=False))
                ),
                name='exact_plant_count_requires_individual_plan',
            ),
            models.CheckConstraint(
                condition=Q(row_count__isnull=True) | Q(row_count__gte=1, individual_bed=False) & (
                    Q(direct_area=True) | Q(parcel__isnull=True, site__isnull=True)
                ),
                name='explicit_rows_are_not_individual_plants',
            ),
            models.CheckConstraint(
                condition=Q(direct_area=False) | Q(
                    bed__isnull=True, crop__isnull=False, individual_bed=False,
                    individual_count__isnull=True, individual_positions=[],
                    estimated_canopy_diameter_m__isnull=True,
                ) & (Q(parcel__isnull=False) | Q(site__isnull=False)),
                name='direct_area_plan_has_one_parent_and_no_individuals',
            ),
        ]
        indexes = [
            models.Index(fields=['project', '-planting_date']),
            models.Index(fields=['project', 'bed', 'planting_date', 'harvest_end_date']),
            models.Index(
                fields=['project', 'bed', 'operational_start_date'],
                name='farm_plan_operational_start',
            ),
            models.Index(fields=['project', 'crop']),
            models.Index(fields=['project', 'season']),
        ]


class Task(TimestampedModel):
    """A farm management task optionally linked to a planting plan."""
    STATUS_CHOICES = [
        ('pending', 'Pending'),
        ('in_progress', 'In Progress'),
        ('completed', 'Completed'),
        ('cancelled', 'Cancelled'),
    ]

    title = models.CharField(max_length=200)
    description = models.TextField(blank=True)
    planting_plan = models.ForeignKey(
        PlantingPlan,
        on_delete=models.SET_NULL,
        related_name='tasks',
        null=True,
        blank=True,
    )
    due_date = models.DateField(null=True, blank=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='pending')
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='tasks')

    season = models.ForeignKey(
        Season, on_delete=models.CASCADE, related_name='tasks', null=True, blank=True,
    )
    crop = models.ForeignKey(
        Crop, on_delete=models.SET_NULL, related_name='tasks', null=True, blank=True,
    )
    field = models.ForeignKey(
        Field, on_delete=models.SET_NULL, related_name='tasks', null=True, blank=True,
    )
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL,
        related_name='assigned_tasks', null=True, blank=True,
    )
    origin = models.CharField(
        max_length=20, default='manual',
        choices=[('manual', 'Manual'), ('automatic', 'Automatic'), ('template', 'Template')],
    )
    template = models.ForeignKey(
        'CropTaskTemplate', on_delete=models.SET_NULL, related_name='tasks', null=True, blank=True,
    )
    deleted_at = models.DateTimeField(null=True, blank=True)
    calculated_due_date = models.DateField(null=True, blank=True)
    due_date_overridden = models.BooleanField(default=False)
    # Stable generator identity: the source identifies an event/template and the
    # occurrence index identifies a repetition, independently of its date.
    source_key = models.CharField(max_length=200, blank=True, default='')
    occurrence_index = models.PositiveIntegerField(default=0)
    suppressed_by_harvest_configuration = models.BooleanField(default=False, editable=False)

    def __str__(self) -> str:
        """Return a string combining task title and status."""
        return f"{self.title} ({self.status})"

    class Meta:
        ordering = ['due_date', '-created_at', 'id']
        indexes = [models.Index(fields=['project', 'season', 'status', 'due_date'])]
        constraints = [
            models.UniqueConstraint(
                fields=['project', 'source_key', 'occurrence_index'],
                condition=~models.Q(source_key=''), name='unique_task_source_occurrence',
            ),
        ]


class CropTaskTemplate(TimestampedModel):
    """A project crop's independently saved task rule."""

    EVENT_CHOICES = [
        ('propagation_start', 'Propagation start'), ('sowing', 'Direct sowing'),
        ('planting', 'Transplanting'), ('harvest_start', 'Harvest start'),
        ('harvest_end', 'Harvest end'), ('calendar_date', 'Date in the year'),
    ]
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='task_templates')
    crop = models.ForeignKey(Crop, on_delete=models.CASCADE, related_name='task_templates')
    title = models.CharField(max_length=200)
    description = models.TextField(blank=True)
    reference_event = models.CharField(max_length=30, choices=EVENT_CHOICES)
    day_offset = models.IntegerField(default=0, help_text='Calendar days relative to the event.')
    repeat_yearly = models.BooleanField(
        default=False, help_text='Repeat once per year for perennial plantings.',
    )
    calendar_month_day = models.CharField(
        max_length=5,
        blank=True,
        default='',
        validators=[validate_month_day],
        help_text='Calendar month and day as MM-DD when reference_event is calendar_date.',
    )
    repeat_interval_days = models.PositiveIntegerField(null=True, blank=True)
    repeat_until = models.CharField(max_length=20, blank=True, default='', choices=[
        ('count', 'Occurrence count'), ('harvest_start', 'Harvest start'),
        ('harvest_end', 'Harvest end'),
    ])
    repeat_count = models.PositiveIntegerField(null=True, blank=True)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['title', 'id']
        constraints = [
            models.CheckConstraint(
                condition=models.Q(repeat_interval_days__isnull=True)
                | models.Q(repeat_interval_days__gte=1, repeat_interval_days__lte=3650),
                name='task_template_repeat_interval_range',
            ),
            models.CheckConstraint(
                condition=models.Q(repeat_count__isnull=True)
                | models.Q(repeat_count__gte=1, repeat_count__lte=1000),
                name='task_template_repeat_count_range',
            ),
            models.CheckConstraint(
                condition=models.Q(repeat_yearly=False)
                | models.Q(repeat_interval_days__isnull=True),
                name='task_template_repeat_mode_exclusive',
            ),
            models.CheckConstraint(
                condition=~models.Q(reference_event='calendar_date')
                | (models.Q(repeat_yearly=True) & ~models.Q(calendar_month_day='')),
                name='task_template_calendar_date_yearly',
            ),
            models.CheckConstraint(
                condition=models.Q(reference_event='calendar_date')
                | models.Q(calendar_month_day=''),
                name='task_template_calendar_month_day_only_for_calendar_date',
            ),
        ]

    def __str__(self) -> str:
        return self.title
