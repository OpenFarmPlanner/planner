"""Crops, suppliers, supplier data, public library, and seed packages."""

import json
import math
import re
from collections.abc import Iterable, Mapping, Sequence
from datetime import date
from decimal import Decimal
from typing import Any
from urllib.parse import urlparse

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.serializers.json import DjangoJSONEncoder
from django.core.validators import MinValueValidator
from django.db import models, transaction
from django.db.models import Q
from django.utils import timezone

from crops.plant_health_values import (
    plant_health_identities,
    validate_plant_health_value,
    validate_public_plant_health_value,
)
from crops.specific_properties import crop_specific_property_errors
from farm.common.offer_pricing import validate_currency_code
from farm.crop_light import CROP_LIGHT_CHOICES, normalize_crop_light, validate_crop_light
from farm.germination import (
    LIGHT_REQUIREMENT_CHOICES as GERMINATION_LIGHT_CHOICES,
)
from farm.germination import (
    TEMPERATURE_REQUIREMENT_CHOICES,
    germination_errors,
    sync_germination_requirements,
)
from farm.growth_durations import (
    GROWTH_DURATION_FIELDS,
    GrowthDurationAliasMixin,
    expand_growth_duration_alias,
)
from farm.harvest_window import validate_annual_harvest_window
from farm.measurements import LENGTH_PLACES
from farm.seed_units import (
    SEED_PACKAGE_UNIT_GRAMS,
    SEED_PACKAGE_UNIT_SEEDS,
    SEED_RATE_UNIT_G_PER_LFM,
    SEED_RATE_UNIT_G_PER_M2,
    SEED_RATE_UNIT_SEEDS_PER_LFM,
    SEED_RATE_UNIT_SEEDS_PER_M2,
    SEED_RATE_UNIT_SEEDS_PER_PLANT,
    SEED_RATE_UNITS,
)
from farm.services.plan_free_seeding import is_plan_free
from farm.sowing_depth import fill_missing_depth_bound, sowing_depth_errors

from .base import TimestampedModel
from .harvests import MIN_HARVEST_QUANTITY, HarvestUnit
from .history import EntityRevision
from .measurement_fields import MeasurementDecimalField
from .projects import Project
from .structure import CULTIVATION_ENVIRONMENT_CHOICES

# Temporary, read-only copy of the free text ``crop_family`` held before it
# became a reference to the curated plant-family list (migration 0112). Kept so
# no value is lost; remove it in a later release once unmapped values are fixed.
LEGACY_CROP_FAMILY_HELP_TEXT = (
    'Deprecated: original free-text crop family before the switch to the curated '
    'plant-family list. Read-only; to be removed in a later release.'
)

# Crop/PublicCrop fields that reference a PlantFamily. Generic copy, compare and
# snapshot code reads and writes them through their raw key (the botanical
# name, ``<field>_id``) so the value stays a plain string and no related row is
# loaded; see crop_field_attname().
PLANT_FAMILY_REFERENCE_FIELDS = frozenset({'crop_family'})

DISPLAY_COLOR_PATTERN = re.compile(r'^#[0-9A-Fa-f]{6}$')


# What a plan's harvest dates are calculated with.
HARVEST_TIMING_FIELDS = (*GROWTH_DURATION_FIELDS.values(), 'harvest_duration_days')


def missing_harvest_timing_q(prefix: str = '') -> Q:
    """Crops that leave at least one harvest timing value to their general Kultur."""
    missing = Q()
    for field in HARVEST_TIMING_FIELDS:
        missing |= Q(**{f'{prefix}{field}__isnull': True})
    return missing


def crop_field_attname(field: str) -> str:
    """The attribute holding ``field``'s raw value on a Crop or PublicCrop."""
    return f'{field}_id' if field in PLANT_FAMILY_REFERENCE_FIELDS else field


def get_crop_field_value(instance: Any, field: str) -> Any:
    """Raw value of a crop field; a plant family comes back as its botanical name."""
    value = getattr(instance, crop_field_attname(field))
    return normalize_crop_light(value) if field == 'light_requirement' else value


def set_crop_field_value(instance: Any, field: str, value: Any) -> None:
    """Assign a raw crop-field value; a plant family accepts its botanical name or row."""
    if field in PLANT_FAMILY_REFERENCE_FIELDS:
        value = getattr(value, 'pk', value) or None
    elif field == 'light_requirement':
        value = normalize_crop_light(value)
    setattr(instance, crop_field_attname(field), value)


def crop_model_kwargs(values: dict[str, Any]) -> dict[str, Any]:
    """``values`` keyed for a model constructor/``create()``/``update()`` call."""
    return {
        crop_field_attname(field): (
            getattr(value, 'pk', value) or None
            if field in PLANT_FAMILY_REFERENCE_FIELDS
            else value
        )
        for field, value in values.items()
    }


class Supplier(TimestampedModel):
    """A seed supplier or manufacturer."""

    NAME_MAX_LENGTH = 200
    HOMEPAGE_URL_MAX_LENGTH = 2048
    SLUG_MAX_LENGTH = 200

    name = models.CharField(max_length=NAME_MAX_LENGTH, help_text="Supplier name")
    homepage_url = models.URLField(
        max_length=HOMEPAGE_URL_MAX_LENGTH, blank=True, help_text="Supplier homepage URL",
    )
    slug = models.SlugField(max_length=SLUG_MAX_LENGTH, blank=True)
    allowed_domains = models.JSONField(default=list, blank=True)
    name_normalized = models.CharField(
        # Unicode case folding can expand one character into three.
        max_length=NAME_MAX_LENGTH * 3,
        editable=False,
        help_text="Normalized name for deduplication"
    )
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='suppliers')

    @staticmethod
    def _normalize_domain(hostname: str) -> str:
        """Normalize one domain value and strip common URL parts."""
        raw = (hostname or '').strip().lower()
        if not raw:
            return ''
        if '://' in raw:
            raw = urlparse(raw).hostname or ''
        raw = raw.split('/')[0].split(':')[0].strip().lower().rstrip('.')
        if raw.startswith('www.'):
            raw = raw[4:]
        return raw

    @classmethod
    def normalize_allowed_domains(cls, domains: list[str] | tuple[str, ...] | None) -> list[str]:
        """Normalize user-provided allowed domains and deduplicate while preserving order."""
        normalized: list[str] = []
        for domain in (domains or []):
            item = cls._normalize_domain(str(domain))
            if item and item not in normalized:
                normalized.append(item)
            if item and f'www.{item}' not in normalized:
                normalized.append(f'www.{item}')
        return normalized

    @staticmethod
    def _is_valid_domain(domain: str) -> bool:
        """Return True if the string looks like a bare hostname."""
        if not domain or len(domain) > 253:
            return False
        if '/' in domain or ':' in domain or ' ' in domain:
            return False
        return bool(re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}', domain))

    def _derive_slug_base(self) -> str:
        try:
            host = self._normalize_domain(urlparse(self.homepage_url).hostname or '')
        except Exception:  # noqa: BLE001
            host = ''
        if host:
            return host.split('.')[0]

        from django.utils.text import slugify
        return slugify(self.name) or 'supplier'

    def _assign_unique_slug(self) -> None:
        from django.utils.text import slugify

        if self.slug:
            base_slug = slugify(self.slug)
        else:
            base_slug = slugify(self._derive_slug_base())
        base_slug = base_slug or 'supplier'

        candidate = base_slug[:self.SLUG_MAX_LENGTH]
        suffix = 2
        qs = Supplier.objects.filter(project_id=self.project_id).exclude(pk=self.pk)
        while qs.filter(slug=candidate).exists():
            ending = f'-{suffix}'
            candidate = f'{base_slug[:self.SLUG_MAX_LENGTH - len(ending)]}{ending}'
            suffix += 1
        self.slug = candidate

    def _derive_default_allowed_domains(self) -> list[str]:
        """Build default allowed domains from homepage host and explicit www variant."""
        try:
            hostname = urlparse(self.homepage_url).hostname or ''
        except Exception:  # noqa: BLE001
            hostname = ''
        normalized = self._normalize_domain(hostname)
        if not normalized:
            return []
        return [normalized, f'www.{normalized}']

    def clean(self) -> None:
        """Validate and normalize mutable supplier fields."""
        super().clean()
        domains = self.normalize_allowed_domains(self.allowed_domains if isinstance(self.allowed_domains, list) else [])
        if not domains:
            domains = self._derive_default_allowed_domains()
        invalid = [domain for domain in domains if not self._is_valid_domain(self._normalize_domain(domain))]
        if invalid:
            raise ValidationError({'allowed_domains': 'Domains müssen gültige Hostnamen ohne Schema oder Pfad sein.'})
        self.allowed_domains = domains

    def save(self, *args: Any, **kwargs: Any) -> None:
        """Save supplier and auto-generate normalized helper fields."""
        from farm.utils import normalize_supplier_name

        if self.name:
            self.name = ' '.join(self.name.split())
        self.name_normalized = normalize_supplier_name(self.name) or ''
        self.allowed_domains = self.normalize_allowed_domains(self.allowed_domains if isinstance(self.allowed_domains, list) else [])
        if not self.allowed_domains:
            self.allowed_domains = self._derive_default_allowed_domains()
        if not self.slug:
            self._assign_unique_slug()

        super().save(*args, **kwargs)

    def __str__(self) -> str:
        """Return the supplier name."""
        return self.name

    class Meta:
        ordering = ['name']
        constraints = [
            models.UniqueConstraint(fields=['project', 'name_normalized'], name='unique_supplier_name_per_project'),
            models.UniqueConstraint(
                fields=['project', 'slug'],
                name='unique_supplier_slug_per_project',
            ),
        ]


def format_crop_display_name(name: str | None, variety: str | None) -> str | None:
    """Build a "name (variety)" label, falling back to whichever part is set."""
    normalized_name = (name or '').strip()
    normalized_variety = (variety or '').strip()
    if normalized_name and normalized_variety:
        return f'{normalized_name} ({normalized_variety})'
    if normalized_name:
        return normalized_name
    if normalized_variety:
        return normalized_variety
    return None


def compute_plants_per_m2(
    row_spacing_m: float | None,
    distance_within_row_m: float | None,
) -> Decimal | None:
    """Plants per square meter for a spacing pair given in meters.

    Formula: 10000 cm² per m² / (row_spacing_cm * plant_spacing_cm). Returns
    None when either spacing is missing or not positive. Shared by
    `Crop.plants_per_m2` and the inheritance resolver, which feeds it the
    effective spacing of a Sorte rather than its own.
    """
    row_spacing_cm = row_spacing_m * 100 if row_spacing_m else None
    plant_spacing_cm = distance_within_row_m * 100 if distance_within_row_m else None

    if not row_spacing_cm or not plant_spacing_cm:
        return None
    if not (
        math.isfinite(row_spacing_cm) and math.isfinite(plant_spacing_cm)
        and row_spacing_cm > 0 and plant_spacing_cm > 0
    ):
        return None

    return Decimal("10000") / (Decimal(str(row_spacing_cm)) * Decimal(str(plant_spacing_cm)))


def is_supplier_domain(url: str, supplier: Supplier | None) -> bool:
    """Return True when URL host matches supplier allowed domains."""
    if not supplier or not url:
        return False
    try:
        host = Supplier._normalize_domain(urlparse(url).hostname or '')
    except Exception:  # noqa: BLE001
        return False
    if not host:
        return False
    domains = [Supplier._normalize_domain(domain) for domain in (supplier.allowed_domains or []) if domain]
    return any(host == domain or host.endswith(f'.{domain}') for domain in domains)


class ActiveCropManager(models.Manager):
    """Default manager that hides soft-deleted crops."""

    def get_queryset(self):
        return super().get_queryset().filter(deleted_at__isnull=True)


class Crop(GrowthDurationAliasMixin, TimestampedModel):
    """A crop or plant type with growth, harvest, and planning metadata."""
    ORIGIN_MANUAL = 'manual'
    ORIGIN_IMPORTED = 'imported'
    ORIGIN_TYPE_CHOICES = [
        (ORIGIN_MANUAL, 'Manual'),
        (ORIGIN_IMPORTED, 'Imported'),
    ]
    CREATION_MANUAL = 'manual'
    CREATION_FILE_IMPORT = 'file_import'
    CREATION_LIBRARY_IMPORT = 'library_import'
    CREATION_ORIGIN_CHOICES = [
        (CREATION_MANUAL, 'Manual'),
        (CREATION_FILE_IMPORT, 'File import'),
        (CREATION_LIBRARY_IMPORT, 'Crop library import'),
    ]
    NUTRIENT_DEMAND_CHOICES = [
        ('low', 'Low'),
        ('medium', 'Medium'),
        ('high', 'High'),
    ]
    
    CULTIVATION_TYPE_CHOICES = [
        ('pre_cultivation', 'Pre-cultivation'),  # Anzucht
        ('direct_sowing', 'Direct Sowing'),  # Direktsaat
    ]
    CULTIVATION_TYPE_VALUES = {item[0] for item in CULTIVATION_TYPE_CHOICES}
    DIRECT_SOWING_SEED_RATE_UNITS = SEED_RATE_UNITS
    PRE_CULTIVATION_AUTO_SEED_RATE_UNITS = {
        SEED_RATE_UNIT_G_PER_M2,
        SEED_RATE_UNIT_G_PER_LFM,
        SEED_RATE_UNIT_SEEDS_PER_M2,
        SEED_RATE_UNIT_SEEDS_PER_LFM,
        SEED_RATE_UNIT_SEEDS_PER_PLANT,
    }
    
    HARVEST_METHOD_CHOICES = [
        ('per_plant', 'Per Plant'),
        ('per_sqm', 'Per m²'),
    ]

    LIGHT_REQUIREMENT_CHOICES = CROP_LIGHT_CHOICES
    WATER_REQUIREMENT_CHOICES = [
        ('low', 'Low water need'),
        ('medium', 'Medium water need'),
        ('high', 'High water need'),
    ]
    # Botanical life cycle: informational only, never drives planning (#2395).
    LIFE_CYCLE_CHOICES = [
        ('annual', 'Annual'),
        ('biennial', 'Biennial'),
        ('perennial', 'Perennial'),
    ]
    # How a planting is planned: one continuous cultivation cycle, or a
    # perennial planting that stays and is harvested every year (#2395).
    PLANNING_TYPE_SINGLE_CYCLE = 'single_cycle'
    PLANNING_TYPE_PERENNIAL = 'perennial'
    PLANNING_TYPE_CHOICES = [
        (PLANNING_TYPE_SINGLE_CYCLE, 'Single-cycle crop'),
        (PLANNING_TYPE_PERENNIAL, 'Perennial planting'),
    ]
    WINTER_HARDINESS_CHOICES = [
        ('hardy', 'Winter-hardy'),
        ('with_protection', 'Hardy with winter protection'),
        ('not_hardy', 'Not winter-hardy'),
    ]

    SEED_TYPE_CHOICES = [
        ('open_pollinated', 'Open-pollinated'),
        ('f1_hybrid', 'F1 hybrid'),
    ]

    # Basic information.
    name = models.CharField(max_length=200)
    variety = models.CharField(max_length=200)
    seed_type = models.CharField(
        max_length=20,
        choices=SEED_TYPE_CHOICES,
        blank=True,
        help_text=(
            'Whether this Sorte is open-pollinated or an F1 hybrid. Blank means unknown. '
            'Set on Sorten only, never inherited from the Kultur or derived from the name.'
        ),
    )
    # Use growth_duration_days instead of days_to_harvest.
    notes = models.TextField(blank=True)
    notes_language_code = models.CharField(
        max_length=10,
        blank=True,
        default='',
        help_text=(
            'Language code of notes imported from or shared with the crop library '
            '(empty when unknown or private).'
        ),
    )
    seed_supplier = models.CharField(
        max_length=200,
        blank=True,
        help_text="Seed supplier/manufacturer (legacy field)",
    )
    deleted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    image_file = models.ForeignKey(
        'MediaFile',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='crops',
        help_text='Referenced media file for this crop image'
    )
    supplier = models.ForeignKey(
        'Supplier',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='crops',
        help_text=(
            'Retired legacy supplier reference. Kept for old files and API clients, '
            'legacy duplicate matching and the product URL domain check; never read '
            'as a preference (see selected_seed_demand_supplier).'
        ),
    )
    selected_seed_demand_supplier = models.ForeignKey(
        'Supplier',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='seed_demand_crops',
        help_text=(
            "The crop's single authoritative supplier choice: drives seed-demand "
            'calculations, offer ordering and the exported supplier name.'
        ),
    )
    supplier_product_url = models.URLField(null=True, blank=True, help_text='Supplier product page URL')
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='crops')
    crop_species = models.ForeignKey(
        'crops.CropSpecies',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='project_crops',
        help_text='Optional official crop species link used when publishing to the public library.',
    )
    general_crop = models.ForeignKey(
        'self',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='varieties',
        help_text=(
            'General crop (Kultur) this variety (Sorte) belongs to and inherits '
            'unset values from. Null for general crops and varieties whose name '
            'collided with a general crop of another species.'
        ),
    )
    source_public_crop = models.ForeignKey(
        'PublicCrop',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='imported_crops',
        help_text=(
            'Library sync link: the public entry this crop pulls updates from and pushes '
            'changes to. Cleared by an unlink; provenance lives in derived_from_public_crop.'
        ),
    )
    derived_from_public_crop = models.ForeignKey(
        'PublicCrop',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='derived_crops',
        help_text=(
            'Provenance: the public entry this crop was imported from or linked to. '
            'Kept when the library link is removed, since values taken from the '
            'library remain CC BY-SA data.'
        ),
    )
    source_public_version = models.IntegerField(null=True, blank=True)
    rejected_public_version = models.IntegerField(
        null=True,
        blank=True,
        help_text=(
            'Public-library version the user explicitly declined to take over. '
            'Only silences the update notice for exactly that version; a newer '
            'public version surfaces the notice again.'
        ),
    )
    origin_type = models.CharField(max_length=50, choices=ORIGIN_TYPE_CHOICES, default=ORIGIN_MANUAL)
    creation_origin = models.CharField(
        max_length=20, choices=CREATION_ORIGIN_CHOICES, null=True, blank=True, editable=False,
    )
    is_modified_from_source = models.BooleanField(default=False)
    library_pinned_fields = models.JSONField(
        default=list,
        blank=True,
        help_text=(
            'Field names (model names, e.g. growth_duration_days) the user keeps locally '
            'on purpose while the crop stays linked to its library entry: they are left '
            'out of every library diff, pull and push. Names only, never values; '
            'meaningless without a sync link and cleared by an unlink.'
        ),
    )
    library_species_kept = models.ForeignKey(
        'crops.CropSpecies',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='+',
        help_text=(
            'Crop species of the linked library entry that the project chose not to adopt '
            'in the crop species review (#2762). Hides that review item until the entry '
            'moves to another species.'
        ),
    )

    # Normalized fields for matching and deduplication.
    name_normalized = models.CharField(
        max_length=200,
        db_index=True,
        editable=False,
        help_text="Normalized name for deduplication"
    )
    variety_normalized = models.CharField(
        max_length=200,
        null=True,
        blank=True,
        db_index=True,
        editable=False,
        help_text="Normalized variety for deduplication"
    )
    
    # Manual planning fields.
    botanical_name = models.CharField(
        max_length=200,
        blank=True,
        help_text=(
            'Latin (botanical) name as the grower writes it, e.g. "Beta vulgaris var. flavescens"; '
            'a Sorte without its own inherits the Kultur\'s. Free text, not validated.'
        ),
    )
    crop_family = models.ForeignKey(
        'crops.PlantFamily',
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name='crops',
        help_text="Plant family for rotation planning, referenced by its botanical name",
    )
    legacy_crop_family = models.CharField(
        max_length=200,
        blank=True,
        editable=False,
        help_text=LEGACY_CROP_FAMILY_HELP_TEXT,
    )
    nutrient_demand = models.CharField(
        max_length=20,
        choices=NUTRIENT_DEMAND_CHOICES,
        blank=True,
        help_text="Nutrient demand level"
    )
    rotation_break_years = models.IntegerField(
        null=True,
        blank=True,
        help_text="Recommended crop rotation break in years before growing this crop family again",
    )
    cultivation_types = models.JSONField(default=list, blank=True)
    tags = models.JSONField(
        default=list,
        blank=True,
        help_text=(
            'The user\'s own tags as a list of names; a Sorte without its own '
            'uses its Kultur\'s. Project data only, never published to the crop library.'
        ),
    )
    cultivation_type = models.CharField(
        max_length=30,
        choices=CULTIVATION_TYPE_CHOICES,
        blank=True,
        help_text="Deprecated single cultivation type (kept for compatibility)"
    )
    
    # Timing fields (in days).
    growth_duration_pre_cultivation_days = models.IntegerField(
        null=True,
        blank=True,
        help_text='Growth duration in days from planting (transplanting) to the first harvest.',
    )
    growth_duration_direct_sowing_days = models.IntegerField(
        null=True,
        blank=True,
        help_text='Growth duration in days from direct sowing to the first harvest.',
    )
    harvest_duration_days = models.IntegerField(
        null=True,
        blank=True,
        help_text="Harvest duration in days (from first to last harvest)"
    )
    annual_harvest_window = models.CharField(
        max_length=11,
        blank=True,
        validators=[validate_annual_harvest_window],
        help_text='One inclusive recurring harvest window for perennials, as MM-DD/MM-DD.',
    )
    first_harvest_delay_years = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text='Whole calendar years after planting before the first eligible harvest.',
    )
    propagation_duration_days = models.IntegerField(
        null=True,
        blank=True,
        help_text="Propagation duration in days"
    )
    
    germination_temperature_optimal_min_c = models.FloatField(
        null=True, blank=True, help_text="Germination temperature in degrees Celsius",
    )
    germination_temperature_optimal_max_c = models.FloatField(
        null=True, blank=True, help_text="Germination temperature in degrees Celsius",
    )
    germination_temperature_min_c = models.FloatField(
        null=True, blank=True, help_text="Germination temperature in degrees Celsius",
    )
    germination_days_min = models.IntegerField(
        null=True, blank=True, help_text="Germination time in days",
    )
    germination_days_max = models.IntegerField(
        null=True, blank=True, help_text="Germination time in days",
    )
    germination_temperature_requirement = models.CharField(
        max_length=30, choices=TEMPERATURE_REQUIREMENT_CHOICES, blank=True,
        help_text="Seed temperature pretreatment. Blank means unknown or inherited; none is explicit.",
    )
    germination_light_requirement = models.CharField(
        max_length=20, choices=GERMINATION_LIGHT_CHOICES, blank=True,
        help_text="Light needed for germination, independently of growing-site light. Blank means unknown or inherited.",
    )
    stratification_days_min = models.IntegerField(null=True, blank=True, help_text="Stratification duration in days")
    stratification_days_max = models.IntegerField(null=True, blank=True, help_text="Stratification duration in days")
    stratification_temperature_min_c = models.FloatField(null=True, blank=True, help_text="Stratification temperature in degrees Celsius")
    stratification_temperature_max_c = models.FloatField(null=True, blank=True, help_text="Stratification temperature in degrees Celsius")
    germination_types = models.JSONField(
        default=list, blank=True,
        help_text="Deprecated requirement list. Retained for old clients and conflicting historical data; remove only after clients migrate and conflicts are resolved.",
    )
    germination_pretreatment = models.TextField(blank=True)
    specific_properties = models.JSONField(
        default=dict, blank=True,
        help_text="Typed values for this record, validated against its species property profile.",
    )

    # Site, life cycle and plant health (descriptive; inherited by Sorten).
    plant_health = models.JSONField(
        null=True, blank=True, default=None, validators=[validate_plant_health_value],
        help_text=(
            'Explicit individual selections. Null inherits; {"entries": []} is an empty override. '
            'Legacy pests_diseases remains explanatory prose.'
        ),
    )
    pests_diseases = models.TextField(
        blank=True,
        help_text='Pests and diseases to watch for, as free text (e.g. carrot fly, late blight).',
    )
    light_requirement = models.JSONField(
        default=list, blank=True, validators=[validate_crop_light],
        help_text='Suitable site light conditions. An empty list means unspecified.',
    )
    water_requirement = models.CharField(
        max_length=20, choices=WATER_REQUIREMENT_CHOICES, blank=True,
        help_text='Water the crop needs. Blank means unknown.',
    )
    life_cycle = models.CharField(
        max_length=20, choices=LIFE_CYCLE_CHOICES, blank=True,
        help_text=(
            'Botanical life cycle: annual, biennial or perennial. Informational only; '
            'planning uses planning_type. Blank means unknown.'
        ),
    )
    planning_type = models.CharField(
        max_length=20, choices=PLANNING_TYPE_CHOICES, blank=True,
        help_text=(
            'Default planning type of new planting plans: single_cycle or perennial. '
            'Blank on a variety inherits the general crop; otherwise blank means single_cycle.'
        ),
    )
    standing_time_years = models.PositiveIntegerField(
        null=True, blank=True, validators=[MinValueValidator(1)],
        help_text='Typical productive lifespan of a perennial crop, in whole years.',
    )
    estimated_canopy_diameter_m = MeasurementDecimalField(
        max_digits=11, decimal_places=LENGTH_PLACES, metric_places=2, null=True, blank=True,
        validators=[MinValueValidator(Decimal('0.01'))],
        help_text='Optional suggested canopy diameter for individual plantings, in metres.',
    )
    winter_hardiness = models.CharField(
        max_length=20, choices=WINTER_HARDINESS_CHOICES, blank=True,
        help_text='Whether the crop survives winter outdoors. Blank means unknown.',
    )

    # Harvest information.
    harvest_method = models.CharField(
        max_length=20,
        choices=HARVEST_METHOD_CHOICES,
        blank=True,
        help_text="Yield unit for expected harvest"
    )
    expected_yield = models.DecimalField(
        max_digits=11,
        decimal_places=3,
        null=True,
        blank=True,
        help_text="Expected yield in kg (per m² or per plant, depending on harvest_method).",
    )
    default_harvest_unit = models.CharField(max_length=5, choices=HarvestUnit.choices, blank=True)
    average_harvest_piece_weight_g = models.DecimalField(
        max_digits=10, decimal_places=3, null=True, blank=True,
        validators=[MinValueValidator(MIN_HARVEST_QUANTITY)],
        help_text='Optional reference mass in grams per harvested piece.',
    )
    average_harvest_bunch_weight_g = models.DecimalField(
        max_digits=10, decimal_places=3, null=True, blank=True,
        validators=[MinValueValidator(MIN_HARVEST_QUANTITY)],
        help_text='Optional reference mass in grams per harvested bunch.',
    )
    allow_deviation_delivery_weeks = models.BooleanField(
        default=False,
        help_text="Allow deviating delivery weeks"
    )
    
    # Planting distances (stored in meters - SI units).
    distance_within_row_m = models.FloatField(
        null=True,
        blank=True,
        help_text="Distance within row in meters (stored in SI units)"
    )
    row_spacing_m = models.FloatField(
        null=True,
        blank=True,
        help_text="Row spacing in meters (stored in SI units)"
    )
    sowing_depth_m = models.FloatField(
        null=True,
        blank=True,
        help_text="Sowing depth in meters, the lower bound of the range (stored in SI units)"
    )
    sowing_depth_max_m = models.FloatField(
        null=True,
        blank=True,
        help_text=(
            "Upper bound of the sowing depth in meters (stored in SI units); "
            "equal to sowing_depth_m for a single depth"
        ),
    )

    # Seeding attributes.
    seed_rate_value = models.FloatField(
        null=True,
        blank=True,
        help_text="Seed rate value (per m², per meter, or per plant, depending on unit)"
    )
    seed_rate_unit = models.CharField(
        max_length=30,
        null=True,
        blank=True,
        help_text="Unit for seed rate (e.g. 'g/m²', 'seeds/m', 'seeds_per_plant')"
    )
    seed_rate_by_cultivation = models.JSONField(null=True, blank=True)
    sowing_calculation_safety_percent = models.FloatField(
        null=True,
        blank=True,
        help_text="Safety margin for seeding calculation in percent (0 or more)"
    )
    seed_rate_direct_value = models.FloatField(
        null=True,
        blank=True,
        help_text="Seed rate for direct sowing"
    )
    seed_rate_direct_unit = models.CharField(
        max_length=30,
        null=True,
        blank=True,
        help_text="Unit for direct sowing seed rate"
    )
    sowing_calculation_safety_percent_direct = models.FloatField(
        null=True,
        blank=True,
        help_text="Safety margin for direct sowing in percent (0 or more)"
    )
    seed_rate_pre_cultivation_value = models.FloatField(
        null=True,
        blank=True,
        help_text="Seed rate for pre-cultivation/transplanting"
    )
    seed_rate_pre_cultivation_unit = models.CharField(
        max_length=30,
        null=True,
        blank=True,
        help_text="Unit for pre-cultivation/transplanting seed rate"
    )
    sowing_calculation_safety_percent_pre_cultivation = models.FloatField(
        null=True,
        blank=True,
        help_text="Safety margin for pre-cultivation/transplanting in percent (0 or more)"
    )
    thousand_kernel_weight_g = models.DecimalField(
        max_digits=6,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="Weight of 1000 kernels in grams"
    )
    seeding_requirement = models.FloatField(
        null=True,
        blank=True,
        help_text="Total seeding requirement (g or seeds, depending on type)"
    )
    seeding_requirement_type = models.CharField(
        max_length=30,
        blank=True,
        help_text="Type of seeding requirement (e.g. 'g', 'seeds')"
    )
    
    # Display settings.

    objects = ActiveCropManager()
    all_objects = models.Manager()
    display_color = models.CharField(
        max_length=7,
        blank=True,
        help_text="Display color for cultivation calendar (hex format: #RRGGBB)"
    )
    
    def clean(self) -> None:
        """Validate the crop; each helper below covers one field group."""
        super().clean()
        errors: dict[str, str] = {}
        self._normalize_legacy_dash_units()
        self._clean_general_crop(errors)
        self._clean_cultivation_types(errors)
        self._clean_non_negative_numbers(errors)
        errors.update(germination_errors(self))
        errors.update(crop_specific_property_errors(self))
        errors.update(sowing_depth_errors(self))
        self._clean_seeding_requirement(errors)
        self._clean_seed_rate_by_cultivation(errors)
        self._clean_seed_rates(errors)
        self._clean_selected_seed_demand_supplier(errors)
        self._clean_display_color(errors)
        self._clean_seed_type(errors)
        if errors:
            raise ValidationError(errors)

    def _clean_general_crop(self, errors: dict[str, str]) -> None:
        if self.general_crop_id is None:
            return
        if not self._is_variety():
            errors['general_crop'] = 'A general crop cannot belong to another general crop.'
            return
        if self.pk is not None and self.general_crop_id == self.pk:
            errors['general_crop'] = 'A crop cannot reference itself as its general crop.'
            return
        general = Crop.all_objects.filter(pk=self.general_crop_id).first()
        if general is None:
            return
        if self.project_id and general.project_id != self.project_id:
            errors['general_crop'] = 'General crop must belong to the same project.'
        elif (general.variety or '').strip():
            errors['general_crop'] = 'General crop must not have a variety.'

    def _normalize_legacy_dash_units(self) -> None:
        """Map the legacy '-' placeholder on unit fields to None."""
        for field_name in (
            'seed_rate_unit', 'seed_rate_direct_unit', 'seed_rate_pre_cultivation_unit',
        ):
            if getattr(self, field_name) == '-':
                setattr(self, field_name, None)

    def _is_variety(self) -> bool:
        return bool((self.variety or '').strip())

    def _effective_cultivation_types(self) -> list[str]:
        if self.cultivation_types:
            return list(self.cultivation_types)
        if self.cultivation_type:
            return [self.cultivation_type]
        general = self._general_crop_for_types()
        if general is None:
            return []
        if general.cultivation_types:
            return list(general.cultivation_types)
        return [general.cultivation_type] if general.cultivation_type else []

    def _general_crop_for_types(self) -> "Crop | None":
        """The general Kultur of a variety, also of one that is not linked or saved yet."""
        if not (self._is_variety() and self.project_id):
            return None
        from farm.services.crop_inheritance import (
            find_general_crop_for_variety,
            get_general_crop,
        )
        from farm.utils import normalize_text

        general = get_general_crop(self) if self.general_crop_id is not None else None
        return general or find_general_crop_for_variety(
            self.project_id,
            crop_species_id=self.crop_species_id,
            name_normalized=self.name_normalized or normalize_text(self.name) or '',
            exclude_pk=self.pk,
        )

    def _clean_cultivation_types(self, errors: dict[str, str]) -> None:
        """Normalize cultivation_types and keep cultivation_type consistent with it."""
        if not isinstance(self.cultivation_types, list):
            errors['cultivation_types'] = 'Cultivation types must be a list.'
            return
        normalized_types = [
            str(item).strip() for item in self.cultivation_types if str(item).strip()
        ]
        if not normalized_types and self.cultivation_type:
            normalized_types = [self.cultivation_type]
        if not normalized_types and self._is_variety():
            self.cultivation_types = []
            self.cultivation_type = ''
            return
        if not normalized_types:
            normalized_types = ['pre_cultivation']
        if len(set(normalized_types)) != len(normalized_types):
            errors['cultivation_types'] = 'Cultivation types must be unique.'
        invalid_types = [
            item for item in normalized_types if item not in self.CULTIVATION_TYPE_VALUES
        ]
        if invalid_types:
            errors['cultivation_types'] = 'Cultivation types contain unsupported values.'
        self.cultivation_types = normalized_types
        if normalized_types and self.cultivation_type not in normalized_types:
            self.cultivation_type = normalized_types[0]

    def _clean_non_negative_numbers(self, errors: dict[str, str]) -> None:
        non_negative_fields = (
            *(
                (field, 'Growth duration must be non-negative.')
                for field in GROWTH_DURATION_FIELDS.values()
            ),
            ('harvest_duration_days', 'Harvest duration must be non-negative.'),
            ('propagation_duration_days', 'Propagation duration must be non-negative.'),
            ('expected_yield', 'Expected yield must be non-negative.'),
            ('rotation_break_years', 'Rotation break must be non-negative.'),
        )
        for field_name, message in non_negative_fields:
            value = getattr(self, field_name)
            if value is not None and value < 0:
                errors[field_name] = message

    def _clean_seeding_requirement(self, errors: dict[str, str]) -> None:
        if self.seeding_requirement is None and self.seeding_requirement_type:
            errors['seeding_requirement'] = 'Seeding requirement value is required when seeding requirement type is set.'
        if self.seeding_requirement is not None and not self.seeding_requirement_type:
            errors['seeding_requirement_type'] = 'Seeding requirement type is required when seeding requirement is set.'

    def _clean_seed_rate_by_cultivation(self, errors: dict[str, str]) -> None:
        if self.seed_rate_by_cultivation is None:
            return
        if not isinstance(self.seed_rate_by_cultivation, dict):
            errors['seed_rate_by_cultivation'] = 'Seed rate by cultivation must be an object.'
            return
        key_set = set(self.seed_rate_by_cultivation.keys())
        if not key_set.issubset(set(self._effective_cultivation_types())):
            errors['seed_rate_by_cultivation'] = 'Seed rate by cultivation keys must be a subset of cultivation_types.'
        for method, payload in self.seed_rate_by_cultivation.items():
            if not isinstance(payload, dict):
                errors['seed_rate_by_cultivation'] = 'Each cultivation seed rate entry must be an object.'
                continue
            value = payload.get('value')
            unit = payload.get('unit')
            if not isinstance(value, (int, float)) or float(value) <= 0:
                errors['seed_rate_by_cultivation'] = 'Seed rate by cultivation values must be positive numbers.'
            if method == 'pre_cultivation' and unit not in self.PRE_CULTIVATION_AUTO_SEED_RATE_UNITS:
                errors['seed_rate_by_cultivation'] = 'Pre-cultivation unit is unsupported.'
            if method == 'direct_sowing' and unit not in self.DIRECT_SOWING_SEED_RATE_UNITS:
                errors['seed_rate_by_cultivation'] = 'Direct-sowing unit is unsupported.'

    def _clean_seed_rates(self, errors: dict[str, str]) -> None:
        """Validate spacing plus the legacy, direct-sowing and pre-cultivation seed rates."""
        non_negative_fields = (
            ('distance_within_row_m', 'In-row spacing must be non-negative.'),
            ('row_spacing_m', 'Row spacing must be non-negative.'),
        )
        for field_name, message in non_negative_fields:
            value = getattr(self, field_name)
            if value is not None and value < 0:
                errors[field_name] = message

        if self.seed_rate_value is not None and self.seed_rate_value <= 0:
            errors['seed_rate_value'] = 'Seed rate value must be greater than zero.'
        if self.seed_rate_unit and self.seed_rate_unit not in self.PRE_CULTIVATION_AUTO_SEED_RATE_UNITS:
            errors['seed_rate_unit'] = 'Seed rate unit is unsupported.'

        self._clean_direct_sowing_seed_rate(errors)
        self._clean_pre_cultivation_seed_rate(errors)

        if self.thousand_kernel_weight_g is not None and self.thousand_kernel_weight_g <= 0:
            errors['thousand_kernel_weight_g'] = 'Thousand kernel weight must be greater than zero.'

    def _clean_direct_sowing_seed_rate(self, errors: dict[str, str]) -> None:
        if self.seed_rate_direct_value is not None and self.seed_rate_direct_value <= 0:
            errors['seed_rate_direct_value'] = 'Direct sowing seed rate value must be greater than zero.'
        if (
            self.seed_rate_direct_value is not None
            and self.seed_rate_direct_unit
            and self.seed_rate_direct_unit not in self.DIRECT_SOWING_SEED_RATE_UNITS
        ):
            errors['seed_rate_direct_unit'] = 'Direct sowing seed rate unit is unsupported.'
        has_direct = 'direct_sowing' in self._effective_cultivation_types()
        if has_direct and self.seed_rate_direct_value is not None and not self.seed_rate_direct_unit:
            errors['seed_rate_direct_unit'] = 'Direct sowing seed rate unit is required when direct sowing value is set.'

    def _clean_pre_cultivation_seed_rate(self, errors: dict[str, str]) -> None:
        if self.seed_rate_pre_cultivation_value is not None and self.seed_rate_pre_cultivation_value <= 0:
            errors['seed_rate_pre_cultivation_value'] = 'Pre-cultivation seed rate value must be greater than zero.'
        if (
            self.seed_rate_pre_cultivation_value is not None
            and self.seed_rate_pre_cultivation_unit
            and self.seed_rate_pre_cultivation_unit not in self.PRE_CULTIVATION_AUTO_SEED_RATE_UNITS
        ):
            errors['seed_rate_pre_cultivation_unit'] = 'Pre-cultivation seed rate unit is unsupported.'
        has_pre = 'pre_cultivation' in self._effective_cultivation_types()
        if has_pre and self.seed_rate_pre_cultivation_value is not None and not self.seed_rate_pre_cultivation_unit:
            errors['seed_rate_pre_cultivation_unit'] = 'Pre-cultivation seed rate unit is required when pre-cultivation value is set.'

    def _clean_selected_seed_demand_supplier(self, errors: dict[str, str]) -> None:
        if self.selected_seed_demand_supplier_id and self.project_id and self.selected_seed_demand_supplier.project_id != self.project_id:
            errors['selected_seed_demand_supplier'] = 'Selected seed demand supplier must belong to the same project.'

    def _clean_seed_type(self, errors: dict[str, str]) -> None:
        if self.seed_type and not (self.variety or '').strip():
            errors['seed_type'] = 'Seed type can only be set on a variety.'

    def _clean_display_color(self, errors: dict[str, str]) -> None:
        if self.display_color and not DISPLAY_COLOR_PATTERN.match(self.display_color):
            errors['display_color'] = 'Display color must be in hex format (#RRGGBB).'

    # Fields whose change marks an imported crop as diverged from its source.
    _SOURCE_DIVERGENCE_TRACKED_FIELDS = {
        'name', 'variety', 'seed_type', 'notes', 'botanical_name', 'crop_family_id',
        'nutrient_demand', 'cultivation_types',
        'cultivation_type', *GROWTH_DURATION_FIELDS.values(), 'harvest_duration_days',
        'propagation_duration_days',
        'annual_harvest_window', 'first_harvest_delay_years',
        'germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c',
        'germination_temperature_min_c', 'germination_days_min', 'germination_days_max',
        'germination_temperature_requirement',
        'germination_light_requirement',
        'stratification_days_min',
        'stratification_days_max',
        'stratification_temperature_min_c',
        'stratification_temperature_max_c',
        'germination_types', 'germination_pretreatment', 'specific_properties',
        'pests_diseases', 'plant_health', 'light_requirement', 'water_requirement', 'life_cycle',
        'standing_time_years', 'winter_hardiness',
        'harvest_method', 'expected_yield', 'average_harvest_piece_weight_g',
        'average_harvest_bunch_weight_g', 'distance_within_row_m',
        'row_spacing_m', 'sowing_depth_m', 'sowing_depth_max_m', 'seed_rate_value', 'seed_rate_unit',
        'seed_rate_by_cultivation',
        'sowing_calculation_safety_percent', 'seed_rate_direct_value', 'seed_rate_direct_unit',
        'sowing_calculation_safety_percent_direct', 'seed_rate_pre_cultivation_value',
        'seed_rate_pre_cultivation_unit', 'sowing_calculation_safety_percent_pre_cultivation',
        'thousand_kernel_weight_g', 'seeding_requirement',
        'seeding_requirement_type', 'supplier_id', 'supplier_product_url', 'image_file_id',
        'selected_seed_demand_supplier_id',
    }
    # Crop defaults a recorded plan reads. Planning types are stored on each
    # plan (#2395), so neither the life cycle nor the default planning type is here.
    _RECORDED_BED_START_FIELDS = {
        'annual_harvest_window', 'cultivation_type', 'cultivation_types',
        'crop_species_id', 'general_crop_id', 'variety_normalized', 'deleted_at',
    }
    # What decides which growing methods a crop's (and its Sorten's) plans may use.
    _GROWING_METHOD_OFFER_FIELDS = {
        'crop_species_id', 'general_crop_id', 'variety_normalized', 'deleted_at',
    }

    def _clear_blank_notes_language(self, kwargs: dict[str, Any]) -> None:
        # Clearing notes removes any library language label so newly typed notes
        # are treated as the user's own text rather than the previous fallback.
        if not (self.notes or '').strip() and self.notes_language_code:
            self.notes_language_code = ''
            if kwargs.get('update_fields') is not None:
                kwargs['update_fields'] = set(kwargs['update_fields']) | {'notes_language_code'}

    def _sync_normalized_fields(self, kwargs: dict[str, Any]) -> None:
        from farm.utils import normalize_text

        self.name_normalized = normalize_text(self.name) or ''
        self.variety_normalized = normalize_text(self.variety)
        update_fields = kwargs.get('update_fields')
        if update_fields is None:
            return
        names = set(update_fields)
        if 'name' in names:
            names.add('name_normalized')
        if 'variety' in names:
            names.add('variety_normalized')
        if len(names) != len(update_fields):
            kwargs['update_fields'] = names

    def _resolve_updated_variety_general_crop_id(
        self, previous: dict[str, Any],
    ) -> int | None:
        from farm.services.crop_inheritance import (
            find_general_crop,
            find_general_crop_for_variety,
        )

        if not previous['variety_normalized']:
            general = find_general_crop_for_variety(
                self.project_id,
                crop_species_id=self.crop_species_id,
                name_normalized=self.name_normalized,
                exclude_pk=self.pk,
            )
            return general.pk if general is not None else None

        if self.crop_species_id == previous['crop_species_id'] or self.crop_species_id is None:
            return self.general_crop_id

        target = find_general_crop(self.project_id, self.crop_species_id, exclude_pk=self.pk)
        if target is None and self.general_crop_id is None:
            target = find_general_crop_for_variety(
                self.project_id,
                crop_species_id=self.crop_species_id,
                name_normalized=self.name_normalized,
                exclude_pk=self.pk,
            )
        return target.pk if target is not None else self.general_crop_id

    def _sync_general_crop_link(
        self, previous: dict[str, Any] | None, kwargs: dict[str, Any],
    ) -> None:
        """Keep ``general_crop_id`` in sync with variety status and species moves."""
        from farm.services.crop_inheritance import find_general_crop_for_variety

        update_fields = kwargs.get('update_fields')
        update_names = set(update_fields) if update_fields is not None else None

        def _set_general_crop_id(new_id: int | None) -> None:
            if new_id == self.general_crop_id:
                return
            self.general_crop_id = new_id
            if update_names is not None:
                kwargs['update_fields'] = update_names | {'general_crop'}

        if not self.variety_normalized:
            _set_general_crop_id(None)
            return

        if previous is None:
            if self.general_crop_id is None and self.deleted_at is None:
                general = find_general_crop_for_variety(
                    self.project_id,
                    crop_species_id=self.crop_species_id,
                    name_normalized=self.name_normalized,
                )
                if general is not None:
                    self.general_crop_id = general.pk
            return

        explicit_general = (
            bool({'general_crop', 'general_crop_id'}.intersection(update_names))
            if update_names is not None
            else self.general_crop_id != previous['general_crop_id']
        )
        if not explicit_general:
            _set_general_crop_id(self._resolve_updated_variety_general_crop_id(previous))

    def _update_linked_varieties_general_crop(
        self,
        variety_ids: list[int],
        general_crop_id: int | None,
        *,
        record_history: bool = True,
    ) -> None:
        from farm.history.records import (
            _serialize_instances_bulk,
            current_revision_batch,
            internal_project_versions,
            record_entity_revisions_bulk,
        )

        if not variety_ids:
            return
        Crop.objects.filter(pk__in=variety_ids).update(general_crop_id=general_crop_id)
        if not record_history or current_revision_batch() is not None:
            return
        ordered_ids = sorted(variety_ids)
        snapshots = _serialize_instances_bulk(Crop, ordered_ids, project=self.project)
        entries = [
            {
                'entity_type': 'crop',
                'object_id': pk,
                'action': EntityRevision.ACTION_UPDATED,
                'snapshot': snapshots[pk],
                'display_name': format_crop_display_name(
                    snapshots[pk].get('name'), snapshots[pk].get('variety'),
                ),
                'changed_fields': ['general_crop_id'],
            }
            for pk in ordered_ids
            if pk in snapshots
        ]
        with internal_project_versions():
            record_entity_revisions_bulk(project=self.project, entries=entries)

    def _orphan_variety_match_q(self, current: dict[str, Any]) -> Q:
        from farm.services.crop_inheritance import find_general_crop

        species_id = current.get('crop_species_id')
        name_normalized = current.get('name_normalized') or ''
        match_q = Q()
        if species_id is not None:
            lowest = find_general_crop(self.project_id, species_id)
            if lowest is not None and lowest.pk == self.pk:
                match_q |= Q(crop_species_id=species_id)
            if name_normalized:
                match_q |= Q(crop_species_id__isnull=True, name_normalized=name_normalized)
        elif name_normalized:
            match_q |= Q(name_normalized=name_normalized)
        return match_q

    def _reconcile_variety_general_crop_links(
        self,
        previous: dict[str, Any] | None,
        current: dict[str, Any],
    ) -> list[int]:
        """Attach matching orphan varieties or detach children when a general crop toggles role."""
        from farm.services.crop_inheritance import GENERAL_CROP_ROW_Q

        was_general = self._is_active_general_row(previous)
        is_general = self._is_active_general_row(current)

        if was_general and not is_general and current.get('deleted_at') is None:
            detached_ids = list(
                Crop.objects.filter(
                    project_id=self.project_id, general_crop_id=self.pk,
                ).values_list('pk', flat=True)
            )
            self._update_linked_varieties_general_crop(detached_ids, None)
            return detached_ids

        identity_changed = (
            previous is None
            or not was_general
            or previous.get('crop_species_id') != current.get('crop_species_id')
            or previous.get('name_normalized') != current.get('name_normalized')
        )
        if not is_general or not identity_changed:
            return []

        match_q = self._orphan_variety_match_q(current)
        if not match_q:
            return []

        orphan_ids = list(
            Crop.objects.filter(
                match_q, project_id=self.project_id, general_crop_id__isnull=True,
            )
            .exclude(GENERAL_CROP_ROW_Q)
            .exclude(pk=self.pk)
            .values_list('pk', flat=True)
        )
        self._update_linked_varieties_general_crop(orphan_ids, self.pk)
        return orphan_ids

    @transaction.atomic
    def save(self, *args: Any, record_history: bool = True, **kwargs: Any) -> None:
        """Save the crop, with an optional caller-owned completed revision.

        A library action that still has derived writes to do records the final
        crop snapshot itself in the same transaction. Plan changes are always
        recorded here.
        """
        self._ensure_project_capacity()
        self._settle_growth_duration_alias()
        if kwargs.get('update_fields') is not None:
            kwargs['update_fields'] = expand_growth_duration_alias(kwargs['update_fields'])
        previous = None
        if self.pk:
            previous = self._stored_row()

        self.light_requirement = normalize_crop_light(self.light_requirement)
        germination_changes = sync_germination_requirements(
            self, previous, kwargs.get('update_fields'),
        )
        if germination_changes and kwargs.get('update_fields') is not None:
            kwargs['update_fields'] = set(kwargs['update_fields']) | germination_changes
        self._normalize_library_pinned_fields()
        fill_missing_depth_bound(self)
        self._flag_source_divergence(previous)
        # Provenance follows the first library link and outlives an unlink.
        if self.source_public_crop_id and not self.derived_from_public_crop_id:
            self.derived_from_public_crop_id = self.source_public_crop_id

        self._sync_normalized_fields(kwargs)
        self._sync_general_crop_link(previous, kwargs)
        self._clear_blank_notes_language(kwargs)
        # A blank variety color is inherited. Only general crops own a base color.
        update_fields = kwargs.get('update_fields')
        if not self.variety_normalized and not self.display_color and (
            update_fields is None or {'variety', 'display_color'}.intersection(update_fields)
        ):
            self.display_color = self._generate_display_color()
            if update_fields is not None:
                kwargs['update_fields'] = set(update_fields) | {'display_color'}

        previous, current, previous_starts = self._save_crop_row(previous, *args, **kwargs)
        changed_fields = self._compute_changed_fields(previous, current)
        reconciled_variety_ids = self._reconcile_variety_general_crop_links(previous, current)
        previous_image = (
            previous.get('image_file_id') if previous and previous['deleted_at'] is None else None
        )
        current_image = current.get('image_file_id') if current.get('deleted_at') is None else None
        if previous_image != current_image:
            from farm.services.crop_media import reconcile_media_orphans

            reconcile_media_orphans(
                self.project_id,
                media_ids={key for key in (previous_image, current_image) if key},
                record_history=True,
            )
        self._reconcile_growing_method_offers(changed_fields, reconciled_variety_ids)
        self._recalculate_related_planting_plan_dates(
            previous, current, changed_fields, reconciled_variety_ids=reconciled_variety_ids,
        )
        if previous_starts:
            from farm.services.bed_capacity import check_crop_recorded_bed_starts

            check_crop_recorded_bed_starts(self, previous_starts)
        self._synchronize_harvest_tasks(previous, current, changed_fields)
        if record_history:
            self._record_save_revision(current, previous, changed_fields)

    def _stored_row(self) -> dict[str, Any] | None:
        """The stored row, as ``values()`` returns it.

        Read through a model instance: for this many columns Django builds that
        query noticeably faster than a ``values()`` one.
        """
        stored = next(iter(Crop.all_objects.filter(pk=self.pk).order_by()), None)
        if stored is None:
            return None
        return {
            field.attname: getattr(stored, field.attname) for field in self._meta.concrete_fields
        }

    def _reconcile_growing_method_offers(
        self, changed_fields: list[str], extra_crop_ids: Sequence[int] = (),
    ) -> None:
        """Clear or give back plan methods once the crops offering them change (#2912)."""
        has_offer_change = (
            'created' not in changed_fields
            and bool(self._GROWING_METHOD_OFFER_FIELDS.intersection(changed_fields))
        )
        if not has_offer_change and not extra_crop_ids:
            return
        from farm.services.growing_methods import reconcile_offered_growing_methods

        reconcile_offered_growing_methods(self.project_id, {self.pk, *extra_crop_ids})

    def _ensure_project_capacity(self) -> None:
        """Refuse a new active crop once the project is at its ceiling (#2379)."""
        from farm.services.data_ceilings import ensure_crop_capacity

        if (
            self._state.adding
            and self.deleted_at is None
            and not getattr(self, '_bypass_project_capacity', False)
        ):
            ensure_crop_capacity(self.project_id)

    def _save_crop_row(
        self, previous: dict[str, Any] | None, *args: Any, **kwargs: Any,
    ) -> tuple[dict[str, Any] | None, dict[str, Any], dict[int, date]]:
        from farm.services.bed_capacity import crop_recorded_bed_starts

        previous, check_recorded_starts = self._lock_crop_allocation_inputs(
            previous, kwargs.get('update_fields'),
        )
        if is_plan_free(self.project_id):
            check_recorded_starts = False
        previous_starts = crop_recorded_bed_starts(self, previous) if check_recorded_starts else {}
        previous_windows = self.timing_window_snapshot() if previous else []
        previous_methods = self.growing_method_snapshot() if previous else []
        super().save(*args, **kwargs)
        self.__dict__.pop('_resolved_general_crop', None)

        current = self._stored_row() or {}
        current['timing_windows'] = self._save_pending_timing_windows(previous_windows)
        current['growing_methods'] = self._save_pending_growing_methods(previous_methods)
        if previous:
            previous['timing_windows'] = previous_windows
            previous['growing_methods'] = previous_methods
        return previous, current, previous_starts

    def _lock_crop_allocation_inputs(
        self, previous: dict[str, Any] | None, update_fields: Iterable[str] | None,
    ) -> tuple[dict[str, Any] | None, bool]:
        from farm.services.crop_inheritance import lock_crop_project

        if previous is None:
            new_general = self.variety_normalized is None
            if new_general:
                lock_crop_project(self.project_id)
            return None, new_general

        fields = self._RECORDED_BED_START_FIELDS | set(HARVEST_TIMING_FIELDS)
        if update_fields is not None:
            names = set(update_fields)
            fields = {
                field for field in fields if field in names or field.removesuffix('_id') in names
            }
        changed = {field for field in fields if previous[field] != getattr(self, field)}
        if not changed:
            return previous, False
        lock_crop_project(self.project_id)
        previous = Crop.all_objects.filter(pk=self.pk).values().get()
        return previous, not changed.isdisjoint(self._RECORDED_BED_START_FIELDS)

    def _synchronize_harvest_tasks(
        self, previous: dict[str, Any] | None, current: dict[str, Any], changed_fields: list[str],
    ) -> None:
        from farm.services.tasks import synchronize_recurring_harvest_tasks

        from .planning import PlantingPlan

        if is_plan_free(self.project_id):
            return
        defaults = {
            'annual_harvest_window', 'first_harvest_delay_years',
            'cultivation_type', 'cultivation_types', 'crop_species_id', 'general_crop_id',
            'variety_normalized', 'deleted_at', *HARVEST_TIMING_FIELDS,
        }
        if current['deleted_at'] is not None:
            return
        is_general = self._is_active_general_row(current)
        general_species_ids = {
            row['crop_species_id'] for row in (previous, current)
            if row and row['crop_species_id'] and not row['variety_normalized']
        }
        if previous is None and not is_general:
            return
        if previous is not None and defaults.isdisjoint(changed_fields):
            return
        affected = Q(crop_id=self.pk)
        if is_general or self._is_active_general_row(previous):
            affected |= Q(crop__general_crop_id=self.pk)
        if general_species_ids:
            affected |= Q(crop__crop_species_id__in=general_species_ids)
        plants = PlantingPlan.objects.filter(project_id=self.project_id).filter(affected)
        synchronize_recurring_harvest_tasks(plants, cancel_obsolete=True)

    @property
    def pending_timing_windows(self) -> list[Any] | None:
        """Timing windows the next ``save()`` writes as the crop's own (``None``: keep them).

        A property so ``Crop(pending_timing_windows=...)``, ``objects.create()``
        and a serializer's ``setattr`` all hand the list to ``save()``.
        """
        return getattr(self, '_pending_timing_windows', None)

    @pending_timing_windows.setter
    def pending_timing_windows(self, windows: list[Any] | None) -> None:
        self._pending_timing_windows = windows

    def timing_window_snapshot(self) -> list[dict[str, Any]]:
        """The crop's own timing windows as stored in a history snapshot."""
        from farm.services.timing_windows import load_timing_window_index

        if not self.pk:
            return []
        windows = load_timing_window_index([self.pk]).get(self.pk, [])
        return [window.snapshot_dict() for window in windows]

    def _save_pending_timing_windows(self, previous_windows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Replace the windows when a write set ``_pending_timing_windows``; return the current ones.

        The serializer and a history restore hand the new list over this way so
        the crop's revision records the windows together with its fields.
        """
        from farm.services.timing_windows import (
            TimingWindow,
            replace_crop_timing_windows,
            sort_windows,
        )

        pending = getattr(self, '_pending_timing_windows', None)
        if pending is None:
            return previous_windows
        del self._pending_timing_windows
        windows = sort_windows(
            window if isinstance(window, TimingWindow) else TimingWindow.from_dict(window)
            for window in pending
        )
        replace_crop_timing_windows(self, windows)
        return [window.snapshot_dict() for window in windows]

    @property
    def pending_growing_methods(self) -> list[Any] | None:
        """Growing methods the next ``save()`` writes (``None``: keep them), as for windows."""
        return getattr(self, '_pending_growing_methods', None)

    @pending_growing_methods.setter
    def pending_growing_methods(self, methods: list[Any] | None) -> None:
        self._pending_growing_methods = methods

    def growing_method_snapshot(self) -> list[dict[str, Any]]:
        """The crop's growing methods, with their windows, as stored in a history snapshot."""
        from farm.services.growing_methods import growing_method_snapshot

        return growing_method_snapshot(self)

    def _save_pending_growing_methods(
        self, previous_methods: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        """Replace the methods when a write set ``_pending_growing_methods``; return the current.

        Plans whose method went away, came back with a restore or whose
        method's growth or harvest duration changed get their calculated
        harvest dates again; a plan whose method link changed gets a revision
        even when its dates stay, so restores and undo can bring it back.
        """
        from farm.services.growing_methods import replace_crop_growing_methods

        from .planning import PlantingPlan

        pending = getattr(self, '_pending_growing_methods', None)
        if pending is None:
            return previous_methods
        del self._pending_growing_methods
        result = replace_crop_growing_methods(self, pending)
        if result.affected_plan_ids:
            self._recalculate_plan_dates(
                PlantingPlan.objects.filter(
                    project_id=self.project_id, pk__in=result.affected_plan_ids,
                ).select_related('crop', 'growing_method'),
                record_plan_ids=result.links.plan_ids,
                snapshot_extras=result.links.snapshot_extras(),
            )
        return result.snapshot

    def _normalize_library_pinned_fields(self) -> None:
        """Drop pins that no longer hold: without a sync link, or on a cleared field."""
        # Local import: the pin rules live with the library sync service.
        from farm.services.public_crops import normalize_library_pinned_fields

        self.library_pinned_fields = normalize_library_pinned_fields(self)

    def _flag_source_divergence(self, previous: dict[str, Any] | None) -> None:
        """Mark a library-derived, still-pristine crop as modified if a tracked field changed.

        Provenance counts as well as the sync link: after an unlink the flag
        still tells provenance readers whether the values are the library's.
        Locally pinned fields do not count: they are deliberately not synced,
        so editing one is not a change to contribute or to reconcile.
        """
        if not previous or previous.get('is_modified_from_source'):
            return
        if not (
            previous.get('source_public_crop_id')
            or previous.get('derived_from_public_crop_id')
        ):
            return
        from farm.services.public_crops import effective_library_pinned_fields

        pinned = {crop_field_attname(field) for field in effective_library_pinned_fields(self)}
        tracked = self._SOURCE_DIVERGENCE_TRACKED_FIELDS - pinned
        health_changed = 'plant_health' in tracked and (
            plant_health_identities(previous.get('plant_health'))
            != plant_health_identities(self.plant_health)
        )
        if health_changed or any(
            previous.get(field) != getattr(self, field) for field in tracked - {'plant_health'}
        ):
            self.is_modified_from_source = True

    @staticmethod
    def _compute_changed_fields(previous: dict[str, Any] | None, current: dict[str, Any]) -> list[str]:
        if not previous:
            return ['created']
        return [
            key for key, value in current.items()
            if key not in {'created_at', 'updated_at'} and previous.get(key) != value
        ]

    def _record_save_revision(
        self,
        current: dict[str, Any],
        previous: dict[str, Any] | None,
        changed_fields: list[str],
    ) -> None:
        serializable_snapshot: dict[str, Any] = json.loads(
            json.dumps(current, cls=DjangoJSONEncoder)
        )
        history_action = getattr(self, '_history_action', None)
        if hasattr(self, '_history_action'):
            del self._history_action
        if history_action is None:
            history_action = EntityRevision.ACTION_CREATED if not previous else EntityRevision.ACTION_UPDATED

        from farm.history.records import record_entity_revision

        record_entity_revision(
            project=self.project,
            entity_type="crop",
            object_id=self.pk,
            action=history_action,
            display_name=format_crop_display_name(self.name, self.variety) or "",
            snapshot=serializable_snapshot,
            changed_fields=changed_fields,
        )

    @staticmethod
    def _is_active_general_row(row: dict[str, Any] | None) -> bool:
        if row is None or row.get('deleted_at') is not None:
            return False
        return not (row.get('variety') or '').strip()

    @staticmethod
    def _general_crop_species_id(row: dict[str, Any] | None) -> int | None:
        if not Crop._is_active_general_row(row):
            return None
        return row.get('crop_species_id')

    @staticmethod
    def _variety_inheritance_key(row: dict[str, Any] | None) -> tuple[bool, int | None, int | None]:
        if row is None or not (row.get('variety') or '').strip():
            return False, None, None
        return True, row.get('general_crop_id'), row.get('crop_species_id')

    def _recalculate_related_planting_plan_dates(
        self,
        previous: dict[str, Any] | None,
        current: dict[str, Any],
        changed_fields: list[str],
        *,
        reconciled_variety_ids: Sequence[int] = (),
    ) -> None:
        """Update stored planting-plan harvest dates after crop timing or inheritance changes."""
        if is_plan_free(self.project_id):
            return
        plans = self._planting_plans_affected_by_timing_change(
            previous, current, changed_fields, reconciled_variety_ids=reconciled_variety_ids,
        )
        if plans is not None:
            self._recalculate_plan_dates(plans)

    def _recalculate_plan_dates(
        self,
        plans: Iterable[Any],
        record_plan_ids: Iterable[int] = (),
        snapshot_extras: Mapping[int, dict[str, Any]] | None = None,
    ) -> None:
        """Store recalculated harvest dates of ``plans`` (this crop's or its Sorten's).

        Plans in ``record_plan_ids`` had their growing method changed outside a
        save; they get a revision for it whether or not their dates change,
        with their ``snapshot_extras`` bookkeeping keys.
        """
        from farm.services.bed_capacity import (
            SuccessionRule,
            check_crop_layout_allocations,
            harvest_timing_expands_bed_occupancy,
        )
        from farm.services.crop_inheritance import (
            build_general_crop_index,
            inherits_from_general_crop,
        )
        from farm.services.tasks import synchronize_recurring_harvest_tasks

        from .planning import PlantingPlan

        plan_list = list(plans)
        extra_record_ids = list(record_plan_ids)
        if not plan_list and not extra_record_ids:
            return

        needs_general_index = any(inherits_from_general_crop(plan.crop) for plan in plan_list)
        general_crop_index = (
            build_general_crop_index(self.project_id) if needs_general_index else None
        )

        plans_to_update = []
        extended_allocations = []
        date_changes: dict[int, list[str]] = {}
        now = timezone.now()
        rule = SuccessionRule.for_project(self.project)
        for plan in plan_list:
            if plan.crop_id == self.pk:
                plan.crop = self
            previous_harvest_date = plan.harvest_date
            previous_harvest_end_date = plan.harvest_end_date
            previous_operational = (
                plan.operational_harvest_start_date, plan.operational_harvest_end_date,
            )
            plan.recalculate_harvest_dates(general_crop_index)
            operational_changed = plan.apply_operational_dates(general_crop_index)
            if (
                plan.harvest_date != previous_harvest_date
                or plan.harvest_end_date != previous_harvest_end_date
                or operational_changed
            ):
                plan.updated_at = now
                plans_to_update.append(plan)
                if harvest_timing_expands_bed_occupancy(plan, rule, *previous_operational):
                    extended_allocations.append(plan)
                date_changes[plan.pk] = [
                    field
                    for field, before in (
                        ("harvest_date", previous_harvest_date),
                        ("harvest_end_date", previous_harvest_end_date),
                    )
                    if getattr(plan, field) != before
                ]

        for plan_id in extra_record_ids:
            date_changes.setdefault(plan_id, []).append("growing_method_id")
        if plans_to_update:
            PlantingPlan.objects.bulk_update(
                plans_to_update,
                ["harvest_date", "harvest_end_date", "updated_at"],
            )
            check_crop_layout_allocations(extended_allocations, self.project)
            # Growing methods and species syncs reach plans without a timing change on a crop.
            synchronize_recurring_harvest_tasks(
                PlantingPlan.objects.filter(pk__in=[plan.pk for plan in plans_to_update]),
                cancel_obsolete=True,
            )
        if date_changes:
            self._record_recalculated_plan_dates(date_changes, snapshot_extras or {})

    def _record_recalculated_plan_dates(
        self,
        changes: dict[int, list[str]],
        snapshot_extras: Mapping[int, dict[str, Any]] | None = None,
    ) -> None:
        from farm.history.records import _entity_display_name, record_entity_revisions_bulk

        from .planning import PlantingPlan

        extras = snapshot_extras or {}
        entries = []
        for plan in PlantingPlan.objects.filter(
            project_id=self.project_id,
            pk__in=changes,
        ).select_related("crop", "bed", "parcel", "site").order_by("pk"):
            values = {
                field.attname: getattr(plan, field.attname) for field in plan._meta.concrete_fields
            }
            values["_project_version_internal"] = True
            values.update(extras.get(plan.pk, {}))
            entries.append({
                "entity_type": "planting_plan",
                "object_id": plan.pk,
                "action": EntityRevision.ACTION_UPDATED,
                "snapshot": json.loads(json.dumps(values, cls=DjangoJSONEncoder)),
                "display_name": _entity_display_name(plan),
                "changed_fields": changes[plan.pk],
            })
        record_entity_revisions_bulk(project=self.project, entries=entries)

    def _inherited_timing_plans_q(
        self,
        previous: dict[str, Any] | None,
        current: dict[str, Any],
        timing_changed_fields: list[str],
        *,
        reconciled_variety_ids: Sequence[int] = (),
    ) -> Q:
        was_general = self._is_active_general_row(previous)
        is_general = self._is_active_general_row(current)
        was_species = self._general_crop_species_id(previous)
        is_species = self._general_crop_species_id(current)
        variety_filter = (
            Q(crop__project_id=self.project_id, crop__variety_normalized__isnull=False)
            & ~Q(crop__variety_normalized='')
        )
        missing_any_timing = missing_harvest_timing_q('crop__')
        affected = Q()
        if reconciled_variety_ids:
            affected |= Q(crop_id__in=list(reconciled_variety_ids)) & missing_any_timing

        if was_general != is_general or was_species != is_species:
            has_new_timing = (
                previous is not None
                or any(current.get(field) is not None for field in HARVEST_TIMING_FIELDS)
            )
            linked = Q()
            if was_general or (is_general and has_new_timing):
                linked |= Q(crop__general_crop_id=self.pk)
            changed_species = {was_species} if was_species is not None else set()
            if is_species is not None and has_new_timing:
                changed_species.add(is_species)
            if changed_species:
                linked |= Q(crop__crop_species_id__in=changed_species)
            if linked:
                affected |= variety_filter & linked & missing_any_timing
            return affected

        if not is_general or not timing_changed_fields:
            return affected
        inherited_timing = Q()
        for field in timing_changed_fields:
            inherited_timing |= Q(**{f'crop__{field}__isnull': True})
        linked = Q(crop__general_crop_id=self.pk)
        if is_species is not None:
            linked |= Q(crop__crop_species_id=is_species)
        return affected | (variety_filter & linked & inherited_timing)

    def _planting_plans_affected_by_timing_change(
        self,
        previous: dict[str, Any] | None,
        current: dict[str, Any],
        changed_fields: list[str],
        *,
        reconciled_variety_ids: Sequence[int] = (),
    ) -> models.QuerySet | None:
        """Return direct plans plus Sorte plans whose effective timing may have changed."""
        from .planning import PlantingPlan

        timing_changed_fields = [
            field for field in HARVEST_TIMING_FIELDS if field in changed_fields
        ]
        affected = self._inherited_timing_plans_q(
            previous, current, timing_changed_fields,
            reconciled_variety_ids=reconciled_variety_ids,
        )
        inheritance_changed = (
            self._variety_inheritance_key(previous) != self._variety_inheritance_key(current)
        )
        missing_own_timing = any(current.get(field) is None for field in HARVEST_TIMING_FIELDS)
        if previous is not None and (
            timing_changed_fields or (inheritance_changed and missing_own_timing)
        ):
            affected |= Q(crop_id=self.pk)
        if previous is not None and not {
            'cultivation_type', 'cultivation_types',
        }.isdisjoint(changed_fields):
            # A plan without a type counts with the crop's default one.
            affected |= Q(cultivation_type='') & (
                Q(crop_id=self.pk) | Q(crop__general_crop_id=self.pk)
            )

        if not affected:
            return None

        return PlantingPlan.objects.filter(
            affected, project_id=self.project_id,
        ).select_related("crop", "growing_method")

    def _generate_display_color(self) -> str:
        """Generate a display color using a Golden Angle HSL strategy."""
        # Use the max ID as index to avoid race conditions (None -> 0).
        max_id = Crop.objects.aggregate(models.Max('id'))['id__max']
        index = max_id if max_id is not None else 0
        
        # Golden Angle HSL strategy: hue=(index×137.508)%360, saturation=65%, lightness=55%.
        golden_angle = 137.508
        hue = (index * golden_angle) % 360
        saturation = 0.65
        lightness = 0.55
        
        # Convert HSL to RGB.
        rgb = self._hsl_to_rgb(hue, saturation, lightness)
        
        # Convert RGB to hex.
        return f"#{rgb[0]:02x}{rgb[1]:02x}{rgb[2]:02x}"

    def _hsl_to_rgb(
        self,
        h: float,
        s: float,
        lightness: float,
    ) -> tuple[int, int, int]:
        """Convert HSL color to RGB."""
        h = h / 360.0
        
        def hue_to_rgb(p: float, q: float, t: float) -> float:
            if t < 0:
                t += 1
            if t > 1:
                t -= 1
            if t < 1/6:
                return p + (q - p) * 6 * t
            if t < 1/2:
                return q
            if t < 2/3:
                return p + (q - p) * (2/3 - t) * 6
            return p
        
        if s == 0:
            r = g = b = lightness
        else:
            q = (
                lightness * (1 + s)
                if lightness < 0.5
                else lightness + s - lightness * s
            )
            p = 2 * lightness - q
            r = hue_to_rgb(p, q, h + 1/3)
            g = hue_to_rgb(p, q, h)
            b = hue_to_rgb(p, q, h - 1/3)
        
        return (int(r * 255), int(g * 255), int(b * 255))

    @property
    def plants_per_m2(self) -> Decimal | None:
        """Plants per square meter from this row's own spacing values."""
        return compute_plants_per_m2(self.row_spacing_m, self.distance_within_row_m)

    def __str__(self) -> str:
        """Return the crop name, with variety in parentheses if set."""
        if self.variety:
            return f"{self.name} ({self.variety})"
        return self.name

    class Meta:
        ordering = ['name', 'variety']
        constraints = [
            models.UniqueConstraint(
                fields=['name_normalized', 'variety_normalized', 'supplier'],
                condition=models.Q(deleted_at__isnull=True),
                name='unique_crop_normalized',
                violation_error_message=(
                    'A crop with this name, variety, and supplier already exists.'
                )
            ),
            models.UniqueConstraint(
                fields=['project', 'name_normalized'],
                condition=(
                    models.Q(deleted_at__isnull=True)
                    & (models.Q(variety_normalized__isnull=True) | models.Q(variety_normalized=''))
                ),
                name='unique_general_crop_name_per_project',
                violation_error_message=(
                    'A general crop with this name already exists in this project.'
                )
            )
        ]


class CropSupplierData(TimestampedModel):
    """Supplier-specific seed metadata attached to one crop."""

    class SeedStatus(models.TextChoices):
        ORGANIC = 'organic', 'Organic'
        IN_CONVERSION = 'in_conversion', 'In conversion'
        CONVENTIONAL = 'conventional', 'Conventional'
        UNKNOWN = 'unknown', 'Unknown'

    class SeedExemptionStatus(models.TextChoices):
        APPROVED = 'approved', 'Approval available'
        NOT_APPROVED = 'not_approved', 'No approval'
        NOT_REQUIRED = 'not_required', 'Not required'
        UNKNOWN = 'unknown', 'Unknown'

    seed_status = models.CharField(
        max_length=20, choices=SeedStatus.choices, default=SeedStatus.UNKNOWN,
    )
    seed_exemption_status = models.CharField(
        max_length=20, choices=SeedExemptionStatus.choices, default=SeedExemptionStatus.UNKNOWN,
        help_text='Manual project-specific note; does not verify approval for a farm or use.',
    )
    crop = models.ForeignKey(Crop, on_delete=models.CASCADE, related_name='supplier_data')
    supplier = models.ForeignKey(Supplier, on_delete=models.CASCADE, related_name='crop_supplier_data')
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='crop_supplier_data')
    supplier_name = models.CharField(max_length=200, blank=True)
    supplier_url = models.URLField(blank=True)
    supplier_product_name = models.CharField(max_length=255, blank=True)
    supplier_product_url = models.URLField(blank=True)
    packaging_sizes = models.JSONField(default=list, blank=True)
    package_currency = models.CharField(
        max_length=3, blank=True, default='', validators=[validate_currency_code],
        help_text='Explicit currency for the package prices on this supplier offer.',
    )
    thousand_kernel_weight_g = models.DecimalField(max_digits=6, decimal_places=2, null=True, blank=True)
    germination_rate = models.FloatField(null=True, blank=True)
    price = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    notes = models.TextField(blank=True)
    source_url = models.URLField(blank=True)

    class Meta:
        ordering = ['crop', 'supplier']
        constraints = [
            models.UniqueConstraint(fields=['crop', 'supplier'], name='unique_crop_supplier_data_per_supplier'),
        ]

    def clean(self) -> None:
        super().clean()
        errors = {}
        if self.thousand_kernel_weight_g is not None and self.thousand_kernel_weight_g <= 0:
            errors['thousand_kernel_weight_g'] = 'Thousand kernel weight must be greater than zero.'
        if self.germination_rate is not None and (self.germination_rate < 0 or self.germination_rate > 100):
            errors['germination_rate'] = 'Germination rate must be between 0 and 100.'
        if self.price is not None and self.price < 0:
            errors['price'] = 'Price must be non-negative.'
        if errors:
            raise ValidationError(errors)


class PublicCrop(GrowthDurationAliasMixin, TimestampedModel):
    """Published crop data in the shared public knowledge base.

    Candidate for extraction into a separate service consumed by OFP over an
    API (under discussion as of 2026-07). Keep this model, its serializer, and
    PublicCropViewSet loosely coupled from farm-project-scoped models/logic
    (Crop, EntityRevision, etc.) so such an extraction stays feasible.

    Public library entries use non-destructive statuses. Project crops
    imported from this table are copied into private project data and keep
    working even when the public entry is later withdrawn or removed.
    """

    STATUS_DRAFT = 'draft'
    STATUS_PUBLISHED = 'published'
    STATUS_WITHDRAWN = 'withdrawn'
    STATUS_REMOVED = 'removed'
    STATUS_CHOICES = [
        (STATUS_DRAFT, 'Draft'),
        (STATUS_PUBLISHED, 'Published'),
        (STATUS_WITHDRAWN, 'Withdrawn'),
        (STATUS_REMOVED, 'Removed'),
    ]
    REMOVAL_REASON_ACCIDENTAL = 'accidental_publication'
    REMOVAL_REASON_TEST_DATA = 'test_data'
    REMOVAL_REASON_DUPLICATE = 'duplicate'
    REMOVAL_REASON_WRONG_MAPPING = 'wrong_mapping'
    REMOVAL_REASON_UNLAWFUL_CONTENT = 'unlawful_content'
    REMOVAL_REASON_SPECIES_REJECTED = 'species_rejected'
    REMOVAL_REASON_PROPOSAL_REJECTED = 'proposal_rejected'
    REMOVAL_REASON_PROPOSAL_WITHDRAWN = 'proposal_withdrawn'
    REMOVAL_REASON_CONTRIBUTION_REVERTED = 'contribution_reverted'
    REMOVAL_REASON_SPECIES_CHANGE = 'species_change'
    REMOVAL_REASON_OTHER = 'other'
    REMOVAL_REASON_CHOICES = [
        (REMOVAL_REASON_ACCIDENTAL, 'Accidental publication'),
        (REMOVAL_REASON_TEST_DATA, 'Test data'),
        (REMOVAL_REASON_DUPLICATE, 'Duplicate'),
        (REMOVAL_REASON_WRONG_MAPPING, 'Wrong mapping'),
        (REMOVAL_REASON_UNLAWFUL_CONTENT, 'Unlawful content'),
        # System-applied only (never offered in the manual removal dialog): set
        # when a moderator rejects the crop species a crop is published
        # under, see crops.services.remove_public_crops_for_rejected_species.
        (REMOVAL_REASON_SPECIES_REJECTED, 'Crop species rejected'),
        # System-applied only: set when a moderator rejects a still-draft
        # new-publish PublicCropChangeProposal (never any other entry's
        # status), see farm.services.public_crops.reject_new_publish_proposal.
        (REMOVAL_REASON_PROPOSAL_REJECTED, 'New-publish proposal rejected'),
        # System-applied only: set when a contributor withdraws their own
        # still-draft new-publish PublicCropChangeProposal (#2502).
        (REMOVAL_REASON_PROPOSAL_WITHDRAWN, 'New-publish proposal withdrawn'),
        # System-applied only: a moderator reverted the live contribution that
        # published the entry (#2419), see farm.services.live_contributions.
        (REMOVAL_REASON_CONTRIBUTION_REVERTED, 'Live contribution reverted'),
        # System-applied only: a committed crop species change (split, merge or
        # swap, #2762) retired the entry; the change records where it went.
        (REMOVAL_REASON_SPECIES_CHANGE, 'Replaced by a crop species change'),
        (REMOVAL_REASON_OTHER, 'Other'),
    ]

    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='public_crops')
    status = models.CharField(max_length=50, choices=STATUS_CHOICES, default=STATUS_PUBLISHED)
    status_changed_at = models.DateTimeField(null=True, blank=True)
    status_changed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='moderated_public_crops',
    )
    removal_reason = models.CharField(max_length=50, choices=REMOVAL_REASON_CHOICES, blank=True)
    status_note = models.TextField(blank=True)
    name = models.CharField(max_length=200)
    variety = models.CharField(max_length=200, blank=True)
    notes = models.TextField(blank=True)
    crop_species = models.ForeignKey(
        'crops.CropSpecies',
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name='public_crops',
        help_text='Official crop species required for new public-library publications.',
    )
    original_language_code = models.CharField(max_length=20, blank=True)
    source_project_crop = models.ForeignKey('Crop', null=True, blank=True, on_delete=models.SET_NULL, related_name='published_public_crops')
    source_project = models.ForeignKey(Project, null=True, blank=True, on_delete=models.SET_NULL, related_name='published_crops')
    version = models.IntegerField(default=1)
    published_at = models.DateTimeField(null=True, blank=True)
    name_normalized = models.CharField(max_length=200, db_index=True, editable=False)
    variety_normalized = models.CharField(max_length=200, blank=True, db_index=True, editable=False)
    botanical_name = models.CharField(
        max_length=200,
        blank=True,
        help_text=(
            'Latin (botanical) name as the grower writes it, e.g. "Beta vulgaris var. flavescens"; '
            'a Sorte without its own inherits the Kultur\'s. Free text, not validated.'
        ),
    )
    crop_family = models.ForeignKey(
        'crops.PlantFamily',
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name='public_crops',
    )
    legacy_crop_family = models.CharField(
        max_length=200,
        blank=True,
        editable=False,
        help_text=LEGACY_CROP_FAMILY_HELP_TEXT,
    )
    nutrient_demand = models.CharField(max_length=20, choices=Crop.NUTRIENT_DEMAND_CHOICES, blank=True)
    seed_type = models.CharField(
        max_length=20,
        choices=Crop.SEED_TYPE_CHOICES,
        blank=True,
        help_text=(
            'Open-pollinated or F1 hybrid. Blank means unknown; '
            'always blank on a species-level entry.'
        ),
    )
    cultivation_types = models.JSONField(default=list, blank=True)
    cultivation_type = models.CharField(max_length=30, choices=Crop.CULTIVATION_TYPE_CHOICES, blank=True)
    growth_duration_pre_cultivation_days = models.IntegerField(
        null=True, blank=True,
        help_text='Growth duration in days from planting (transplanting) to the first harvest.',
    )
    growth_duration_direct_sowing_days = models.IntegerField(
        null=True, blank=True,
        help_text='Growth duration in days from direct sowing to the first harvest.',
    )
    harvest_duration_days = models.IntegerField(null=True, blank=True)
    annual_harvest_window = models.CharField(
        max_length=11,
        blank=True,
        validators=[validate_annual_harvest_window],
        help_text='One inclusive recurring harvest window for perennials, as MM-DD/MM-DD.',
    )
    first_harvest_delay_years = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text='Whole calendar years after planting before the first eligible harvest.',
    )
    propagation_duration_days = models.IntegerField(null=True, blank=True)
    germination_temperature_optimal_min_c = models.FloatField(
        null=True, blank=True, help_text="Germination temperature in degrees Celsius",
    )
    germination_temperature_optimal_max_c = models.FloatField(
        null=True, blank=True, help_text="Germination temperature in degrees Celsius",
    )
    germination_temperature_min_c = models.FloatField(
        null=True, blank=True, help_text="Germination temperature in degrees Celsius",
    )
    germination_days_min = models.IntegerField(
        null=True, blank=True, help_text="Germination time in days",
    )
    germination_days_max = models.IntegerField(
        null=True, blank=True, help_text="Germination time in days",
    )
    germination_temperature_requirement = models.CharField(
        max_length=30, choices=TEMPERATURE_REQUIREMENT_CHOICES, blank=True,
        help_text="Seed temperature pretreatment. Blank means unknown or inherited; none is explicit.",
    )
    germination_light_requirement = models.CharField(
        max_length=20, choices=GERMINATION_LIGHT_CHOICES, blank=True,
        help_text="Light needed for germination, independently of growing-site light. Blank means unknown or inherited.",
    )
    stratification_days_min = models.IntegerField(null=True, blank=True, help_text="Stratification duration in days")
    stratification_days_max = models.IntegerField(null=True, blank=True, help_text="Stratification duration in days")
    stratification_temperature_min_c = models.FloatField(null=True, blank=True, help_text="Stratification temperature in degrees Celsius")
    stratification_temperature_max_c = models.FloatField(null=True, blank=True, help_text="Stratification temperature in degrees Celsius")
    germination_types = models.JSONField(
        default=list, blank=True,
        help_text="Deprecated requirement list. Retained for old clients and conflicting historical data; remove only after clients migrate and conflicts are resolved.",
    )
    germination_pretreatment = models.TextField(blank=True)
    specific_properties = models.JSONField(
        default=dict, blank=True,
        help_text="Typed values for this record, validated against its species property profile.",
    )
    plant_health = models.JSONField(
        null=True, blank=True, default=None,
        validators=[validate_public_plant_health_value],
        help_text=(
            'Explicit catalogue UUID references only; unresolved project names remain private.'
        ),
    )
    pests_diseases = models.TextField(blank=True)
    light_requirement = models.JSONField(
        default=list, blank=True, validators=[validate_crop_light],
    )
    water_requirement = models.CharField(
        max_length=20, choices=Crop.WATER_REQUIREMENT_CHOICES, blank=True,
    )
    life_cycle = models.CharField(
        max_length=20, choices=Crop.LIFE_CYCLE_CHOICES, blank=True,
        help_text='Botanical life cycle: annual, biennial or perennial. Informational only.',
    )
    recommended_planning_type = models.CharField(
        max_length=20, choices=Crop.PLANNING_TYPE_CHOICES, blank=True,
        help_text=(
            'Non-binding recommended planning type for common cultivation practice. Blank on a '
            'variety inherits the general entry; otherwise blank suggests single_cycle.'
        ),
    )
    standing_time_years = models.PositiveIntegerField(
        null=True, blank=True, validators=[MinValueValidator(1)],
        help_text='Typical productive lifespan of a perennial crop, in whole years.',
    )
    winter_hardiness = models.CharField(
        max_length=20, choices=Crop.WINTER_HARDINESS_CHOICES, blank=True,
    )
    harvest_method = models.CharField(max_length=20, choices=Crop.HARVEST_METHOD_CHOICES, blank=True)
    expected_yield = models.DecimalField(
        max_digits=11,
        decimal_places=3,
        null=True,
        blank=True,
        help_text="Expected yield in kg (per m² or per plant, depending on harvest_method).",
    )
    average_harvest_piece_weight_g = models.DecimalField(
        max_digits=10, decimal_places=3, null=True, blank=True,
        validators=[MinValueValidator(MIN_HARVEST_QUANTITY)],
        help_text='Optional reference mass in grams per harvested piece.',
    )
    average_harvest_bunch_weight_g = models.DecimalField(
        max_digits=10, decimal_places=3, null=True, blank=True,
        validators=[MinValueValidator(MIN_HARVEST_QUANTITY)],
        help_text='Optional reference mass in grams per harvested bunch.',
    )
    allow_deviation_delivery_weeks = models.BooleanField(default=False)
    distance_within_row_m = models.FloatField(null=True, blank=True)
    row_spacing_m = models.FloatField(null=True, blank=True)
    sowing_depth_m = models.FloatField(
        null=True, blank=True, help_text="Sowing depth in meters, the lower bound of the range",
    )
    sowing_depth_max_m = models.FloatField(
        null=True, blank=True,
        help_text="Upper bound of the sowing depth in meters; equal to sowing_depth_m for a single depth",
    )
    seed_rate_value = models.FloatField(null=True, blank=True)
    seed_rate_unit = models.CharField(max_length=30, null=True, blank=True)
    seed_rate_by_cultivation = models.JSONField(null=True, blank=True)
    thousand_kernel_weight_g = models.DecimalField(max_digits=6, decimal_places=2, null=True, blank=True)
    seeding_requirement = models.FloatField(null=True, blank=True)
    seeding_requirement_type = models.CharField(max_length=30, blank=True)
    display_color = models.CharField(max_length=7, blank=True)
    seed_packages = models.JSONField(default=list, blank=True)
    companions = models.JSONField(
        default=list,
        blank=True,
        help_text=(
            'Good and bad neighbours of the species-level entry: one object per neighbour '
            'with species (id) and species_name, or family (botanical name), plus kind, '
            'reason and note. See docs/crop-companions.md.'
        ),
    )
    field_provenance = models.JSONField(
        default=dict,
        blank=True,
        encoder=DjangoJSONEncoder,
        help_text=(
            'Field-group provenance, curation status (community/reviewed/curated), '
            'explicit protection flag, source references, scope, author and revision (#2418).'
        ),
    )

    class Meta:
        ordering = ['name', 'variety']

    def clean(self) -> None:
        super().clean()
        errors = crop_specific_property_errors(self)
        if errors:
            raise ValidationError(errors)

    # Set by a list that loads the general entries of its page at once.
    general_entry_for_types: 'PublicCrop | None' = None

    def needs_general_entry_types(self) -> bool:
        """Whether only the general entry tells which growth duration is the default one."""
        return bool(
            (self.variety or '').strip() and self.crop_species_id
            and not (self.cultivation_types or self.cultivation_type)
            and all(getattr(self, field) is not None for field in GROWTH_DURATION_FIELDS.values())
        )

    def default_growth_duration_type(self) -> str:
        if not (self.cultivation_types or self.cultivation_type):
            filled = [
                duration_type for duration_type, field in GROWTH_DURATION_FIELDS.items()
                if getattr(self, field) is not None
            ]
            if len(filled) == 1:
                return filled[0]
        return super().default_growth_duration_type()

    def _general_crop_for_types(self) -> 'PublicCrop | None':
        """The published general entry a variety without own cultivation types uses."""
        if self.general_entry_for_types is not None:
            return self.general_entry_for_types
        if not (self.variety or '').strip() or not self.crop_species_id:
            return None
        from farm.services.public_crops import find_general_public_crop

        return find_general_public_crop(self.crop_species_id)

    def save(self, *args: Any, **kwargs: Any) -> None:
        from farm.utils import normalize_text

        self._settle_growth_duration_alias()
        if kwargs.get('update_fields') is not None:
            kwargs['update_fields'] = expand_growth_duration_alias(kwargs['update_fields'])
        self.name_normalized = normalize_text(self.name) or ''
        self.variety_normalized = normalize_text(self.variety) or ''
        self.light_requirement = normalize_crop_light(self.light_requirement)
        previous = PublicCrop.objects.filter(pk=self.pk).values(
            'germination_types', 'germination_temperature_requirement', 'germination_light_requirement',
        ).first() if self.pk else None
        germination_changes = sync_germination_requirements(self, previous, kwargs.get('update_fields'))
        if germination_changes and kwargs.get('update_fields') is not None:
            kwargs['update_fields'] = set(kwargs['update_fields']) | germination_changes
        fill_missing_depth_bound(self)
        if self.status == self.STATUS_PUBLISHED and self.published_at is None:
            self.published_at = timezone.now()
        super().save(*args, **kwargs)

    @property
    def created_by_label(self) -> str:
        """Public attribution shown to every user for this entry.

        Must never surface the account email address, the username, or the
        (private, project-scoped) registration name. Attribution is opt-in:
        it shows the user's explicitly configured public display name
        (``accounts.models.PublicProfile.public_display_name``), or is
        empty (rendered as anonymous by callers) if none was set.
        """
        if not self.created_by:
            return ''
        public_profile = getattr(self.created_by, 'public_profile', None)
        return public_profile.public_display_name if public_profile else ''

    def descriptions_by_language(self) -> dict[str, str]:
        """language code → public description, for every stored translation."""
        return {
            translation.language_code: translation.description
            for translation in self.translations.all()
            if translation.description
        }

    def localized_description(self, language_code: str | None) -> tuple[str, str | None]:
        """Public description in the best available language, plus that language.

        Falls back to :attr:`notes` (the original-language text, kept in sync
        with the original translation row) so entries published before
        translations existed keep rendering.
        """
        from config.languages import resolve_translation

        text, used = resolve_translation(self.descriptions_by_language(), language_code)
        if text:
            return text, used
        notes = (self.notes or '').strip()
        if notes:
            return notes, (self.original_language_code or None)
        return '', None

    def trade_names_by_language(self) -> dict[str, dict[str, str]]:
        """language code → ``{name, source_url}``, for every stored trade name."""
        return {
            trade_name.language_code: {'name': trade_name.name, 'source_url': trade_name.source_url}
            for trade_name in self.trade_names.all()
        }

    def variety_trade_name(self, language_code: str | None) -> str | None:
        """Trade name in exactly ``language_code``, or None.

        Deliberately no fallback chain: another language's trade name is not
        what this variety is sold as here, and the original name needs no
        "only available in …" label.
        """
        from config.languages import normalize_language_tag

        if not (self.variety or '').strip():
            return None
        requested = normalize_language_tag(language_code)
        for trade_name in self.trade_names.all():
            if trade_name.language_code == requested:
                return trade_name.name
        return None

    def variety_display(self, language_code: str | None) -> str:
        """``"Poire jaune (Gelbe Birne)"`` with a trade name, else the original name."""
        trade_name = self.variety_trade_name(language_code)
        if trade_name:
            return f'{trade_name} ({self.variety})'
        return self.variety

    def display_name(self, language_code: str | None, region: str | None = None) -> tuple[str, str]:
        """Species common name in the requested language, plus that language.

        ``variety`` is deliberately not part of this: the original variety name
        is never translated (see :meth:`variety_display` for trade names).
        Callers combine the two themselves.
        """
        if self.crop_species_id and self.crop_species is not None:
            return self.crop_species.localized_name(language_code, region)
        # Pre-species legacy entries only ever had their own single-language
        # name; surfacing it unchanged beats showing an empty cell.
        return self.name, (self.original_language_code or '')

    def canonical_name(self) -> str:
        """Canonical crop-type name derived from the linked ``crop_species``, if any."""
        if self.crop_species_id and self.crop_species is not None:
            return self.crop_species.canonical_name(self.original_language_code)
        return self.name

    def __str__(self) -> str:
        return f"{self.name} ({self.variety})" if self.variety else self.name


class PublicCropTranslation(models.Model):
    """Translatable editorial text of one public crop entry, per language.

    Only the free-text public description is language-dependent. The variety
    name, supplier, spacings, durations, temperatures and every other
    numeric/technical field stay on :class:`PublicCrop` because they are
    language-independent facts, not translatable prose.
    """

    public_crop = models.ForeignKey(
        PublicCrop,
        on_delete=models.CASCADE,
        related_name='translations',
    )
    language_code = models.CharField(max_length=10, db_index=True)
    description = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['language_code']
        constraints = [
            models.UniqueConstraint(
                fields=['public_crop', 'language_code'],
                name='unique_public_crop_translation_per_language',
            ),
        ]

    def save(self, *args: Any, **kwargs: Any) -> None:
        self.language_code = (self.language_code or '').strip().lower()
        super().save(*args, **kwargs)

    def __str__(self) -> str:
        return f'{self.public_crop_id} [{self.language_code}]'


class PublicCropTradeName(models.Model):
    """The name a variety is sold under in one language area, if any.

    Not a translation of :attr:`PublicCrop.variety`: the original name stays
    the entry's identity, and a trade name exists only where the variety is
    actually traded under it (``Gelbe Birne`` → ``Poire jaune``). Only variety
    entries carry trade names, never a species-level general entry. See
    docs/rfc-variety-trade-names.md.
    """

    public_crop = models.ForeignKey(
        PublicCrop,
        on_delete=models.CASCADE,
        related_name='trade_names',
    )
    language_code = models.CharField(max_length=10, db_index=True)
    name = models.CharField(max_length=200)
    # Folding expands ß/œ/æ, so the key can outgrow the 200-character name.
    name_normalized = models.CharField(max_length=400, db_index=True, editable=False)
    source_url = models.URLField(max_length=500, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='created_public_crop_trade_names',
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='updated_public_crop_trade_names',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['language_code']
        constraints = [
            models.UniqueConstraint(
                fields=['public_crop', 'language_code'],
                name='unique_public_crop_trade_name_per_language',
            ),
        ]

    def save(self, *args: Any, **kwargs: Any) -> None:
        from farm.utils import normalize_search_text

        self.language_code = (self.language_code or '').strip().lower()
        self.name = ' '.join((self.name or '').split())
        self.name_normalized = normalize_search_text(self.name)
        update_fields = kwargs.get('update_fields')
        if update_fields is not None:
            kwargs['update_fields'] = set(update_fields) | {'name', 'name_normalized'}
        super().save(*args, **kwargs)

    def __str__(self) -> str:
        return f'{self.public_crop_id} [{self.language_code}] {self.name}'


class PublicCropTradeNameEvent(models.Model):
    """Append-only history of one entry's trade names, per language.

    Kept apart from :class:`PublicCropRevision` on purpose: a trade-name edit
    must not bump ``PublicCrop.version`` (that would raise edit conflicts for
    anyone editing the entry itself), and a revert has to restore one
    language's name without rolling back unrelated field edits.
    """

    ACTION_SET = 'set'
    ACTION_REMOVED = 'removed'
    ACTION_REVERTED = 'reverted'
    ACTION_CHOICES = [
        (ACTION_SET, 'Set'),
        (ACTION_REMOVED, 'Removed'),
        (ACTION_REVERTED, 'Reverted'),
    ]

    public_crop = models.ForeignKey(
        PublicCrop,
        on_delete=models.CASCADE,
        related_name='trade_name_events',
    )
    language_code = models.CharField(max_length=10)
    action = models.CharField(max_length=20, choices=ACTION_CHOICES)
    old_name = models.CharField(max_length=200, blank=True)
    new_name = models.CharField(max_length=200, blank=True)
    old_source_url = models.URLField(max_length=500, blank=True)
    new_source_url = models.URLField(max_length=500, blank=True)
    reverted_event = models.ForeignKey(
        'self',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='reverts',
    )
    origin_api = models.BooleanField(
        default=False,
        help_text='Whether this change came through a CropLibraryApiToken-authenticated request.',
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='public_crop_trade_name_events',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at', '-id']


class PublicCropReport(models.Model):
    """A signed-in user's report that something on a library entry is wrong.

    Trade names are edited without prior moderation; reports are the
    after-the-fact signal that sends moderators to a name worth checking.
    ``subject`` keeps the model open for other report targets later.
    """

    SUBJECT_TRADE_NAME = 'trade_name'
    SUBJECT_CHOICES = [
        (SUBJECT_TRADE_NAME, 'Trade name'),
    ]

    REASON_NOT_SOLD_UNDER_THIS_NAME = 'not_sold_under_this_name'
    REASON_SELF_TRANSLATED = 'self_translated'
    REASON_WRONG_VARIETY = 'wrong_variety'
    REASON_SPAM = 'spam'
    REASON_OTHER = 'other'
    REASON_CHOICES = [
        (REASON_NOT_SOLD_UNDER_THIS_NAME, 'Not sold under this name'),
        (REASON_SELF_TRANSLATED, 'Self-translated'),
        (REASON_WRONG_VARIETY, 'Wrong variety'),
        (REASON_SPAM, 'Spam'),
        (REASON_OTHER, 'Other'),
    ]

    STATUS_OPEN = 'open'
    STATUS_RESOLVED = 'resolved'
    STATUS_DISMISSED = 'dismissed'
    STATUS_CHOICES = [
        (STATUS_OPEN, 'Open'),
        (STATUS_RESOLVED, 'Resolved'),
        (STATUS_DISMISSED, 'Dismissed'),
    ]

    public_crop = models.ForeignKey(
        PublicCrop,
        on_delete=models.CASCADE,
        related_name='reports',
    )
    subject = models.CharField(max_length=20, choices=SUBJECT_CHOICES, default=SUBJECT_TRADE_NAME)
    language_code = models.CharField(max_length=10, blank=True)
    reported_name = models.CharField(
        max_length=200,
        blank=True,
        help_text='The trade name as it read when the report was made.',
    )
    reason = models.CharField(max_length=40, choices=REASON_CHOICES)
    note = models.TextField(blank=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_OPEN)
    reported_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='public_crop_reports',
    )
    resolved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='resolved_public_crop_reports',
    )
    resolved_at = models.DateTimeField(null=True, blank=True)
    resolution_note = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['created_at', 'id']
        constraints = [
            models.UniqueConstraint(
                fields=['public_crop', 'subject', 'language_code', 'reported_by'],
                condition=Q(status='open'),
                name='unique_open_public_crop_report_per_user',
            ),
        ]


class PublicCropStatusEvent(models.Model):
    """Audit trail for public crop publication and moderation status changes."""

    public_crop = models.ForeignKey(PublicCrop, on_delete=models.CASCADE, related_name='status_events')
    from_status = models.CharField(max_length=50, blank=True)
    to_status = models.CharField(max_length=50)
    reason = models.CharField(max_length=50, blank=True)
    note = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='public_crop_status_events',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at', '-id']


class PublicCropDiscussionTopic(models.Model):
    """A focused discussion about one shared crop-library entry."""

    public_crop = models.ForeignKey(PublicCrop, on_delete=models.CASCADE, related_name='discussion_topics')
    title = models.CharField(max_length=240)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='public_crop_discussion_topics',
    )
    revision = models.ForeignKey(
        'PublicCropRevision',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='discussion_topics',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at', '-id']


class PublicCropDiscussionComment(models.Model):
    """A comment or reply in a public-crop discussion topic."""

    topic = models.ForeignKey(PublicCropDiscussionTopic, on_delete=models.CASCADE, related_name='comments')
    parent = models.ForeignKey('self', null=True, blank=True, on_delete=models.SET_NULL, related_name='replies')
    body = models.TextField()
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='public_crop_discussion_comments',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    edited_at = models.DateTimeField(null=True, blank=True)
    deleted_at = models.DateTimeField(null=True, blank=True)
    deleted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='deleted_public_crop_discussion_comments',
    )

    class Meta:
        ordering = ['created_at', 'id']


class PublicCropChangePackage(models.Model):
    """The crop-library changes one API token prepared, for a moderator to confirm (#2931).

    A token that prepares library changes (``ProjectApiToken.prepares_library_changes``)
    never writes to the library itself: every entry edit and crop species
    correction it sends becomes a pending ``PublicCropChangeProposal`` in the
    token's open package. Further changes join that package until a moderator
    confirms it (or its preparer discards it); the next change then starts a
    new one. Confirmed and left-over changes keep their package, so the
    queue and the version history can name it. See
    docs/crop-library-architecture.md ("Prepared changes from moderator tokens").
    """

    STATUS_OPEN = 'open'
    STATUS_COMPLETED = 'completed'
    STATUS_CHOICES = [
        (STATUS_OPEN, 'Collecting changes'),
        (STATUS_COMPLETED, 'Completed'),
    ]

    COMPLETED_CONFIRMED = 'confirmed'
    COMPLETED_DISCARDED = 'discarded'
    COMPLETED_EMPTY = 'empty'
    COMPLETED_REASON_CHOICES = [
        (COMPLETED_CONFIRMED, 'Confirmed by a moderator'),
        (COMPLETED_DISCARDED, 'Discarded by its preparer'),
        (COMPLETED_EMPTY, 'Every change was decided'),
    ]

    prepared_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='crop_library_change_packages',
    )
    api_token = models.ForeignKey(
        'ProjectApiToken',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='crop_library_change_packages',
    )
    token_name = models.CharField(
        max_length=120,
        blank=True,
        help_text='The token\'s label when the package was started; cleared with the account.',
    )
    token_prefix = models.CharField(
        max_length=16,
        blank=True,
        help_text='Non-secret display prefix of the token that prepared the changes.',
    )
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_OPEN)
    completed_reason = models.CharField(
        max_length=20, choices=COMPLETED_REASON_CHOICES, blank=True,
    )
    completed_at = models.DateTimeField(null=True, blank=True)
    completed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='+',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['created_at', 'id']
        constraints = [
            models.UniqueConstraint(
                fields=['api_token'],
                condition=Q(status='open', api_token__isnull=False),
                name='unique_open_change_package_per_token',
            ),
        ]

    def __str__(self) -> str:
        return f'Change package {self.pk} ({self.token_prefix or "-"}, {self.status})'


class GrowthDurationHistoryQuerySet(models.QuerySet):
    """Reads stored JSON that names the single ``growth_duration_days`` in today's fields.

    Nothing is rewritten; see ``farm.services.legacy_growth_durations``. Covers model
    rows and ``values()``; a ``values_list()`` of the JSON upgrades it itself.
    """

    def _fetch_all(self) -> None:
        is_fetched = self._result_cache is not None
        super()._fetch_all()
        if not is_fetched and self._result_cache and not isinstance(self._result_cache[0], tuple):
            self._upgrade(self._result_cache)

    def _upgrade(self, rows: list[Any]) -> None:
        raise NotImplementedError


class PublicCropChangeProposalQuerySet(GrowthDurationHistoryQuerySet):
    def _upgrade(self, rows: list[Any]) -> None:
        from farm.services.legacy_growth_durations import upgrade_proposals

        upgrade_proposals([
            row for row in rows if isinstance(row, dict | PublicCropChangeProposal)
        ])


class PublicCropRevisionQuerySet(GrowthDurationHistoryQuerySet):
    def _upgrade(self, rows: list[Any]) -> None:
        from farm.services.legacy_growth_durations import upgrade_revisions

        upgrade_revisions([row for row in rows if isinstance(row, dict | PublicCropRevision)])


class PublicCropChangeProposal(models.Model):
    """Reviewed edit proposal for a shared crop-library entry.

    Originally an edit-only queue (`KIND_EDIT`); extended to also cover a
    brand-new publish (`KIND_NEW_PUBLISH`), where `public_crop` points at a
    `PublicCrop` row created with `status=STATUS_DRAFT` — invisible everywhere
    else until a moderator approves the proposal and the entry is published.
    See docs/account-trust-levels.md and the "Legacy reviewed change
    proposals" section of docs/crop-library-architecture.md.
    """

    STATUS_PENDING = 'pending'
    STATUS_APPROVED = 'approved'
    # Some field groups accepted, the others rejected (#2415).
    STATUS_PARTIALLY_APPROVED = 'partially_approved'
    STATUS_REJECTED = 'rejected'
    # Withdrawn by the contributor while still pending review (#2502).
    STATUS_WITHDRAWN = 'withdrawn'
    # Closed automatically when the contributor withdrew the target entry (#2598).
    STATUS_CLOSED = 'closed'
    # Merged into another proposal (#2416, displayed by #2502).
    STATUS_MERGED = 'merged'
    # Published directly under the contribution policy, without a moderator
    # decision (#2419); a record of the live write, never a pending review.
    STATUS_LIVE = 'live'
    # A live contribution a moderator reverted afterwards (#2419).
    STATUS_REVERTED = 'reverted'
    STATUS_CHOICES = [
        (STATUS_PENDING, 'Pending'),
        (STATUS_APPROVED, 'Approved'),
        (STATUS_PARTIALLY_APPROVED, 'Partially approved'),
        (STATUS_REJECTED, 'Rejected'),
        (STATUS_WITHDRAWN, 'Withdrawn'),
        (STATUS_CLOSED, 'Closed'),
        (STATUS_MERGED, 'Merged'),
        (STATUS_LIVE, 'Published directly'),
        (STATUS_REVERTED, 'Reverted'),
    ]

    KIND_EDIT = 'edit'
    KIND_NEW_PUBLISH = 'new_publish'
    # A crop species correction a moderator's token prepared (#2931); applied on
    # approval through the browser's relink service.
    KIND_SPECIES_CORRECTION = 'species_correction'
    KIND_CHOICES = [
        (KIND_EDIT, 'Edit'),
        (KIND_NEW_PUBLISH, 'New publish'),
        (KIND_SPECIES_CORRECTION, 'Crop species correction'),
    ]

    public_crop = models.ForeignKey(PublicCrop, on_delete=models.CASCADE, related_name='change_proposals')
    source_project = models.ForeignKey(
        Project,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='public_crop_change_proposals',
        help_text=(
            'Farm project from which this contribution was submitted, when originating '
            'from a project crop or project API token (#2502).'
        ),
    )
    source_crop = models.ForeignKey(
        Crop,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='public_crop_change_proposals',
        help_text=(
            'Originating project crop for a queued publication or sync contribution (#2416).'
        ),
    )
    kind = models.CharField(max_length=20, choices=KIND_CHOICES, default=KIND_EDIT)
    origin_api = models.BooleanField(
        default=False,
        help_text='Whether this proposal was created through a ProjectApiToken-authenticated request.',
    )
    origin_declared_agent = models.BooleanField(
        default=False,
        help_text='Whether the request self-declared as an automated/agent client (X-Client-Declared-Type).',
    )
    summary = models.CharField(max_length=240)
    proposed_data = models.JSONField(default=dict, blank=True, encoder=DjangoJSONEncoder)
    base_version = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text='Version of the entry an edit proposal was submitted against. Empty for a new '
        'publish and for edit proposals recorded before base revisions existed (#2414).',
    )
    base_state = models.JSONField(
        default=dict,
        blank=True,
        encoder=DjangoJSONEncoder,
        help_text='Canonical values of the proposed field groups at submission: the stored and '
        'the effective value of each field and the entry it was inherited from. Empty when the '
        'base is unknown. See farm/services/public_crop_proposals.py.',
    )
    revision = models.PositiveIntegerField(
        default=1,
        help_text=(
            'Monotonically incremented whenever a pending proposal is updated or '
            'consolidated; invalidates stale moderator reviews (#2416).'
        ),
    )
    active_dedupe_key = models.CharField(
        max_length=160,
        null=True,
        blank=True,
        help_text=(
            'Scoped deduplication key enforced while pending so concurrent submissions '
            'consolidate into one active proposal. Cleared once decided/withdrawn/merged (#2416).'
        ),
    )
    consolidation_events = models.JSONField(
        default=list,
        blank=True,
        encoder=DjangoJSONEncoder,
        help_text=(
            'Privacy-safe audit trail of creation, updates, group cancellations, and '
            'merges on this proposal (#2416).'
        ),
    )
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_PENDING)
    proposed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='public_crop_change_proposals',
    )
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='reviewed_public_crop_change_proposals',
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    withdrawn_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text='Timestamp when the contributor withdrew a pending contribution (#2502).',
    )
    merged_into = models.ForeignKey(
        'self',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='merged_proposals',
        help_text='Target proposal this contribution was merged into (#2416).',
    )
    review_note = models.TextField(blank=True)
    live_version = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text='Entry version a live contribution produced (#2419); empty for reviewed ones.',
    )
    paired_contribution = models.ForeignKey(
        'self',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='+',
        help_text=(
            'The other half of one submission whose groups were split into a live and a '
            'reviewed part (#2419).'
        ),
    )
    routing = models.JSONField(
        default=dict,
        blank=True,
        encoder=DjangoJSONEncoder,
        help_text=(
            'Why the submission or each of its field groups went live or to review: '
            '{whole_review_reason, groups: [{group, fields, route, reason}]} (#2419).'
        ),
    )
    moderator_seen_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text='When a moderator marked a live contribution as seen; not a review (#2419).',
    )
    moderator_seen_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='+',
    )
    reverted_at = models.DateTimeField(null=True, blank=True)
    reverted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='+',
    )
    revert_result = models.JSONField(
        default=dict,
        blank=True,
        encoder=DjangoJSONEncoder,
        help_text=(
            'Field groups a revert restored and those it left because a later edit changed '
            'them (#2419).'
        ),
    )
    group_decisions = models.JSONField(
        default=list,
        blank=True,
        encoder=DjangoJSONEncoder,
        help_text='The moderator\'s decision on each field group of a field-group review: '
        'group key, proposed fields, accept or reject and an optional note. Empty when the '
        'proposal was decided as a whole. See farm/services/public_crop_proposals.py.',
    )
    proposed_provenance = models.JSONField(
        default=dict,
        blank=True,
        encoder=DjangoJSONEncoder,
        help_text=(
            'Optional contributor-supplied source references and scope/context per field group '
            'awaiting moderator review; never carries review or protection status (#2418).'
        ),
    )
    rejection_undo_token = models.CharField(
        max_length=64,
        null=True,
        blank=True,
        help_text=(
            'Opaque token returned only to the rejecting moderator to undo an accidental '
            'single rejection during the undo window; cleared on undo or later decisions (#2380).'
        ),
    )
    rejection_undo_expires_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text=(
            'Deadline until which the active rejection can be undone; matches the delayed '
            'rejection notification visibility timestamp (#2380).'
        ),
    )
    rejection_notification_id = models.IntegerField(
        null=True,
        blank=True,
        help_text=(
            'ID of the held rejection notification created for this rejection, so undoing '
            'deletes that exact pending notification before it becomes visible (#2380).'
        ),
    )
    approval_undo_token = models.CharField(
        max_length=64,
        null=True,
        blank=True,
        help_text=(
            'Opaque token returned only to the approving moderator (in a browser session) '
            'to undo a single approval during the undo window; cleared on undo or later '
            'decisions (#3164).'
        ),
    )
    approval_undo_expires_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text=(
            'Deadline until which the active approval can be undone; matches the delayed '
            'approval notification visibility timestamp (#3164).'
        ),
    )
    approval_notification_id = models.IntegerField(
        null=True,
        blank=True,
        help_text=(
            'ID of the held approval notification created for this approval, so undoing '
            'deletes that exact pending notification before it becomes visible (#3164).'
        ),
    )
    approval_undo_snapshot = models.JSONField(
        default=dict,
        blank=True,
        encoder=DjangoJSONEncoder,
        help_text=(
            'Minimal pre-approval state captured for undoing a single approval within the '
            'undo window; cleared on undo or later decisions (#3164).'
        ),
    )
    package = models.ForeignKey(
        PublicCropChangePackage,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='proposals',
        help_text=(
            'The package of a change a moderator\'s token prepared (#2931); empty for every '
            'other contribution.'
        ),
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    objects = PublicCropChangeProposalQuerySet.as_manager()

    class Meta:
        ordering = ['-created_at', '-id']
        indexes = [
            models.Index(
                fields=['status', '-created_at'], name='crop_proposal_status_created',
            ),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=['active_dedupe_key'],
                condition=Q(status='pending', active_dedupe_key__isnull=False),
                name='unique_pending_crop_proposal_dedupe_key',
            ),
        ]


class PublicCropChangeProposalMessage(models.Model):
    """A private message between the contributor and the moderators on one contribution (#2753).

    Plain text, shown verbatim and never translated; it cannot be edited or
    deleted after sending. Only the contributor and moderators can read it,
    so it never appears in public history, discussions or API-token
    responses. A contributor's reply stays "unhandled" until a moderator
    answers, marks it as done or reopens the contribution. See
    farm/services/contribution_messages.py and docs/account-trust-levels.md.
    """

    ROLE_CONTRIBUTOR = 'contributor'
    ROLE_MODERATOR = 'moderator'
    ROLE_CHOICES = [
        (ROLE_CONTRIBUTOR, 'Contributor'),
        (ROLE_MODERATOR, 'Moderator'),
    ]

    proposal = models.ForeignKey(
        PublicCropChangeProposal, on_delete=models.CASCADE, related_name='messages',
    )
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='+',
        help_text=(
            'Writer of the message. A contributor\'s messages are deleted with their '
            'account; a moderator\'s stay without this reference.'
        ),
    )
    author_role = models.CharField(max_length=20, choices=ROLE_CHOICES)
    body = models.TextField(
        help_text=(
            'Plain text, at most 2000 characters, stored verbatim apart from outer '
            'whitespace.'
        ),
    )
    handled_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text=(
            'For a contributor reply: when a moderator answered it, marked it as done or '
            'reopened the contribution. Empty while the reply waits for a moderator.'
        ),
    )
    handled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='+',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['created_at', 'id']
        indexes = [
            models.Index(fields=['proposal', 'created_at'], name='crop_proposal_msg_thread'),
            models.Index(
                fields=['proposal'],
                condition=Q(author_role='contributor', handled_at__isnull=True),
                name='crop_proposal_msg_unhandled',
            ),
        ]

    def __str__(self) -> str:
        return f'{self.author_role} message on proposal {self.proposal_id}'


class PublicCropChangeProposalInternalNote(models.Model):
    """An internal moderator-only note on a crop-library contribution (#3166).

    Stored in its own table so contributor-facing message thread queries can
    never accidentally leak an internal note. Plain text, at most 2000
    characters, shown verbatim, never translated, and cannot be edited.
    """

    proposal = models.ForeignKey(
        PublicCropChangeProposal,
        on_delete=models.CASCADE,
        related_name='internal_notes',
    )
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='+',
        help_text=(
            'Moderator who wrote the note. Kept as null after the moderator\'s '
            'account is deleted; deleted entirely when the contributor\'s account '
            'is permanently deleted.'
        ),
    )
    body = models.TextField(
        help_text=(
            'Plain text, at most 2000 characters, stored verbatim apart from outer '
            'whitespace.'
        ),
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['created_at', 'id']
        indexes = [
            models.Index(fields=['proposal', 'created_at'], name='crop_proposal_note_thread'),
        ]

    def __str__(self) -> str:
        return f'internal note on proposal {self.proposal_id}'


class PublicCropModerationSuggestion(models.Model):
    """An AI client's suggested decision on one pending contribution (#2751).

    Written only through a moderator's API token or MCP connection with the
    ``library_moderation_suggest`` opt-in; one per proposal, a new one replaces
    it. It has no effect of its own: it never changes the proposal, the entry
    or a notification, and only moderators see it in the app. It belongs to the
    reviewed state (proposal revision and entry version) and is outdated once
    either changes. Deleted with its proposal, and by ``cleanup_history``
    30 days after the proposal was decided. See
    farm/services/moderation_suggestions.py and docs/crop-library-architecture.md.
    """

    RECOMMENDATION_APPROVE = 'approve'
    RECOMMENDATION_REJECT = 'reject'
    RECOMMENDATION_UNCLEAR = 'unclear'
    RECOMMENDATION_CHOICES = [
        (RECOMMENDATION_APPROVE, 'Approve'),
        (RECOMMENDATION_REJECT, 'Reject'),
        (RECOMMENDATION_UNCLEAR, 'Unclear'),
    ]

    CONNECTION_MCP = 'mcp_connection'
    CONNECTION_API_TOKEN = 'api_token'
    CONNECTION_CHOICES = [
        (CONNECTION_MCP, 'MCP connection'),
        (CONNECTION_API_TOKEN, 'API token'),
    ]

    proposal = models.OneToOneField(
        PublicCropChangeProposal, on_delete=models.CASCADE, related_name='ai_suggestion',
    )
    recommendation = models.CharField(max_length=10, choices=RECOMMENDATION_CHOICES)
    reason = models.TextField(help_text='Plain text, at most 1000 characters.')
    group_decisions = models.JSONField(
        default=list,
        blank=True,
        encoder=DjangoJSONEncoder,
        help_text=(
            'Suggested decision per open field group: [{group, decision: accept or reject, '
            'note}], covering every open group when given; empty for a whole decision.'
        ),
    )
    sources = models.JSONField(
        default=list,
        blank=True,
        help_text='Up to 10 http(s) source URLs, each at most 500 characters.',
    )
    review_note_draft = models.TextField(
        blank=True,
        help_text='Draft of the note to the contributor; plain text, at most 2000 characters.',
    )
    proposal_revision = models.PositiveIntegerField(
        help_text='Proposal revision the suggestion was made for.',
    )
    entry_version = models.PositiveIntegerField(
        help_text='Version of the library entry the suggestion was made for.',
    )
    connection_kind = models.CharField(max_length=20, choices=CONNECTION_CHOICES)
    connection_name = models.CharField(
        max_length=200,
        help_text='Name of the MCP client or API token that wrote the suggestion, shown to '
        'moderators. No account reference is stored.',
    )
    submitted_at = models.DateTimeField(help_text='When this suggestion was stored.')

    class Meta:
        ordering = ['-submitted_at', '-id']

    def __str__(self) -> str:
        return f'{self.recommendation} suggestion on proposal {self.proposal_id}'


class PublicCropModerationSuggestionOutcome(models.Model):
    """How a moderator's decision related to the AI suggestion it had (#2751).

    One row per decided proposal that had a current suggestion, replaced when
    the proposal is decided again and removed when a rejection is undone or
    reopened. Holds no person and no text, so moderators see only totals.
    ``cleanup_history`` keeps 90 days for the evaluation in the moderation view.
    """

    OUTCOME_MATCHED = 'matched'
    OUTCOME_CHANGED = 'changed'
    OUTCOME_OPPOSITE = 'opposite'
    # The suggestion recommended neither approving nor rejecting.
    OUTCOME_UNCLEAR = 'unclear'
    OUTCOME_CHOICES = [
        (OUTCOME_MATCHED, 'Matched the suggestion'),
        (OUTCOME_CHANGED, 'Changed the suggestion'),
        (OUTCOME_OPPOSITE, 'Went against the suggestion'),
        (OUTCOME_UNCLEAR, 'Suggestion was unclear'),
    ]

    proposal = models.OneToOneField(
        PublicCropChangeProposal,
        on_delete=models.CASCADE,
        related_name='ai_suggestion_outcome',
    )
    recommendation = models.CharField(
        max_length=10, choices=PublicCropModerationSuggestion.RECOMMENDATION_CHOICES,
    )
    decision = models.CharField(
        max_length=20,
        help_text='The proposal status the decision set: approved, partially_approved or rejected.',
    )
    outcome = models.CharField(max_length=10, choices=OUTCOME_CHOICES)
    decided_at = models.DateTimeField(db_index=True)

    def __str__(self) -> str:
        return f'{self.outcome} decision on proposal {self.proposal_id}'


class PublicCropRevision(models.Model):
    """Immutable version snapshot for a shared public-library crop."""

    ACTION_CREATED = 'created'
    ACTION_UPDATED = 'updated'
    ACTION_RESTORED = 'restored'
    ACTION_SPECIES_RELINKED = 'species_relinked'
    ACTION_APPROVAL_UNDONE = 'approval_undone'
    ACTION_CHOICES = [
        (ACTION_CREATED, 'Created'),
        (ACTION_UPDATED, 'Updated'),
        (ACTION_RESTORED, 'Restored'),
        (ACTION_SPECIES_RELINKED, 'Crop species relinked'),
        (ACTION_APPROVAL_UNDONE, 'Approval undone'),
    ]

    public_crop = models.ForeignKey(PublicCrop, on_delete=models.CASCADE, related_name='revisions')
    version = models.PositiveIntegerField()
    action = models.CharField(max_length=20, choices=ACTION_CHOICES, default=ACTION_UPDATED)
    snapshot = models.JSONField(default=dict, encoder=DjangoJSONEncoder)
    field_provenance = models.JSONField(
        default=dict,
        blank=True,
        encoder=DjangoJSONEncoder,
        help_text=(
            'Revision-bound field-group provenance and protection snapshot at this version (#2418).'
        ),
    )
    changed_fields = models.JSONField(default=list, blank=True, encoder=DjangoJSONEncoder)
    restored_from_version = models.PositiveIntegerField(null=True, blank=True)
    species_change = models.ForeignKey(
        'CropSpeciesChange',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='revisions',
        help_text='The crop species change (split, merge or swap) that wrote this revision.',
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='public_crop_revisions',
    )
    origin_api = models.BooleanField(
        default=False, help_text='Written through an API token rather than a browser session.',
    )
    origin_declared_agent = models.BooleanField(
        default=False,
        help_text=(
            'The client declared itself an automated agent (X-Client-Declared-Type); self-reported.'
        ),
    )
    origin_api_token_prefix = models.CharField(
        max_length=16,
        blank=True,
        default='',
        db_default='',
        help_text=(
            'Non-secret display prefix of the project API token that wrote this version (#2761); '
            'empty for browser sessions and MCP OAuth connections.'
        ),
    )
    prepared_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='+',
        help_text=(
            'Who prepared the change through an API token when a moderator confirmed it '
            '(#2931); ``created_by`` is the confirming moderator then.'
        ),
    )
    created_at = models.DateTimeField(auto_now_add=True)

    objects = PublicCropRevisionQuerySet.as_manager()

    class Meta:
        ordering = ['-version', '-id']
        constraints = [
            models.UniqueConstraint(fields=['public_crop', 'version'], name='unique_public_crop_revision_version'),
        ]

    def __str__(self) -> str:
        return f"{self.public_crop} v{self.version}"


class PublicCropSpeciesRelinkRequest(models.Model):
    """A "Kulturart korrigieren" relink still waiting on a species proposal.

    A moderator correcting a wrong ``crop_species`` mapping can apply the
    relink straight away only when the target species is already published.
    When they propose the target species instead, the entry has to stay on its
    current (wrong, but reviewed) species until the proposal is decided:
    pointing it at a ``proposed`` species would block import, update and
    discussion for everyone, and a later rejection would drag the entry into
    ``crops.services.remove_public_crops_for_rejected_species`` even though
    nothing was wrong with the entry itself.

    This row remembers the correction so approving the species completes it
    without the moderator having to repeat the action.
    """

    STATUS_PENDING = 'pending'
    STATUS_COMPLETED = 'completed'
    STATUS_CANCELLED = 'cancelled'
    STATUS_CHOICES = [
        (STATUS_PENDING, 'Pending'),
        (STATUS_COMPLETED, 'Completed'),
        (STATUS_CANCELLED, 'Cancelled'),
    ]

    public_crop = models.ForeignKey(
        PublicCrop,
        on_delete=models.CASCADE,
        related_name='species_relink_requests',
    )
    from_crop_species = models.ForeignKey(
        'crops.CropSpecies',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='public_crop_relinks_away',
    )
    to_crop_species = models.ForeignKey(
        'crops.CropSpecies',
        on_delete=models.CASCADE,
        related_name='public_crop_relinks_to',
    )
    # None means "leave the variety as it is when this completes"; an empty
    # string is a deliberate request to clear it. Distinct from
    # ``PublicCrop.variety`` (blank=True, never null) for that reason.
    to_variety = models.CharField(max_length=200, null=True, blank=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_PENDING)
    note = models.TextField(blank=True)
    resolution_note = models.TextField(blank=True)
    requested_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='public_crop_species_relink_requests',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-created_at', '-id']
        constraints = [
            models.UniqueConstraint(
                fields=['public_crop'],
                condition=Q(status='pending'),
                name='unique_pending_public_crop_species_relink',
            ),
        ]

    def __str__(self) -> str:
        return f'{self.public_crop_id} -> species {self.to_crop_species_id} ({self.status})'


class CropSpeciesChange(models.Model):
    """A moderator's reviewed split, merge or swap of crop species in the library (#2762).

    Modelled on iNaturalist's taxon changes: the change is drafted with input
    and output species, every library entry of the inputs is mapped
    (:class:`CropSpeciesChangeEntry`), the impact is previewed, and only the
    commit moves the entries. Committing changes the library; projects linked
    to a moved entry are notified, and a swap is applied to their linked crops
    unless the project confirms crop library changes first.
    """

    TYPE_SPLIT = 'split'
    TYPE_MERGE = 'merge'
    TYPE_SWAP = 'swap'
    TYPE_CHOICES = [
        (TYPE_SPLIT, 'Split'),
        (TYPE_MERGE, 'Merge'),
        (TYPE_SWAP, 'Swap'),
    ]

    STATUS_DRAFT = 'draft'
    STATUS_COMMITTED = 'committed'
    STATUS_REVERTED = 'reverted'
    STATUS_CANCELLED = 'cancelled'
    STATUS_CHOICES = [
        (STATUS_DRAFT, 'Draft'),
        (STATUS_COMMITTED, 'Committed'),
        (STATUS_REVERTED, 'Reverted'),
        (STATUS_CANCELLED, 'Cancelled'),
    ]

    change_type = models.CharField(max_length=20, choices=TYPE_CHOICES)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_DRAFT)
    input_species = models.ManyToManyField(
        'crops.CropSpecies', related_name='species_changes_as_input',
    )
    output_species = models.ManyToManyField(
        'crops.CropSpecies', related_name='species_changes_as_output',
    )
    reason = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='crop_species_changes_created',
    )
    committed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='crop_species_changes_committed',
    )
    reverted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='crop_species_changes_reverted',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    committed_at = models.DateTimeField(null=True, blank=True)
    reverted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-created_at', '-id']

    def __str__(self) -> str:
        return f'{self.change_type} #{self.pk} ({self.status})'


class CropSpeciesChangeEntry(models.Model):
    """Where one library entry of a change's input species goes.

    ``before_*`` and ``applied_version`` are written by the commit: they are
    what a revert restores and how it recognises an entry edited since.
    """

    ACTION_MOVE = 'move'
    ACTION_KEEP = 'keep'
    ACTION_WITHDRAW = 'withdraw'
    ACTION_CHOICES = [
        (ACTION_MOVE, 'Move to an output species'),
        (ACTION_KEEP, 'Keep on the input species'),
        (ACTION_WITHDRAW, 'Withdraw from the library'),
    ]

    change = models.ForeignKey(CropSpeciesChange, on_delete=models.CASCADE, related_name='entries')
    public_crop = models.ForeignKey(
        PublicCrop,
        null=True,
        on_delete=models.SET_NULL,
        related_name='species_change_entries',
        help_text=(
            'Cleared when the entry is deleted for good; the row stays as the record of the change.'
        ),
    )
    action = models.CharField(max_length=20, choices=ACTION_CHOICES, blank=True)
    target_species = models.ForeignKey(
        'crops.CropSpecies',
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name='species_change_entries_as_target',
    )
    suggested_species = models.ForeignKey(
        'crops.CropSpecies',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='species_change_entries_as_suggestion',
        help_text='Output species suggested from the entry\'s names, botanical name and notes.',
    )
    before_species = models.ForeignKey(
        'crops.CropSpecies',
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name='species_change_entries_as_before',
    )
    before_state = models.JSONField(
        default=dict,
        blank=True,
        encoder=DjangoJSONEncoder,
        help_text=(
            'Status, removal reason and status note before the commit, plus the status '
            'timestamp the commit left (applied_status_changed_at).'
        ),
    )
    applied_version = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text=(
            'Entry version the commit left behind; a later edit makes the change unrevertible.'
        ),
    )

    class Meta:
        ordering = ['id']
        constraints = [
            models.UniqueConstraint(
                fields=['change', 'public_crop'], name='unique_crop_species_change_entry',
            ),
        ]

    def __str__(self) -> str:
        return f'{self.change_id}: {self.public_crop_id} -> {self.action or "unmapped"}'


class SeedPackage(TimestampedModel):
    """Sold package option for a crop."""

    UNIT_GRAMS = SEED_PACKAGE_UNIT_GRAMS
    UNIT_SEEDS = SEED_PACKAGE_UNIT_SEEDS
    UNIT_CHOICES = [
        (UNIT_GRAMS, 'Grams'),
        (UNIT_SEEDS, 'Seeds'),
    ]

    crop = models.ForeignKey('Crop', on_delete=models.CASCADE, related_name='seed_packages')
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='seed_packages')
    size_value = models.DecimalField(max_digits=10, decimal_places=1)
    size_unit = models.CharField(max_length=10, choices=UNIT_CHOICES, default=UNIT_GRAMS)
    evidence_text = models.CharField(max_length=200, blank=True)
    last_seen_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['size_unit', 'size_value']
        constraints = [
            models.UniqueConstraint(
                fields=['crop', 'size_value', 'size_unit'],
                name='unique_seed_package_per_crop_size_unit',
            )
        ]

    def clean(self) -> None:
        super().clean()
        if self.size_value is not None and self.size_value <= 0:
            raise ValidationError({'size_value': 'Package size must be greater than zero.'})
        if self.size_unit not in {self.UNIT_GRAMS, self.UNIT_SEEDS}:
            raise ValidationError({'size_unit': 'Unsupported package size unit.'})

    def __str__(self) -> str:
        return f"{self.crop.name} {self.size_value} {self.size_unit}"


class CropCompanion(TimestampedModel):
    """A good or bad neighbour of a general crop (Kultur) for mixed cropping.

    Between two Kulturen the relation is one shared pair: it is stored once,
    with the lower crop id in ``crop``, and reads the same from both sides. A
    relation to a plant family or to a free-text neighbour (an imported name
    that matched no crop) belongs to ``crop`` alone. Rules and their use in
    planning: ``docs/crop-companions.md``.
    """

    KIND_GOOD = 'good'
    KIND_BAD = 'bad'
    KIND_CHOICES = [
        (KIND_GOOD, 'Good neighbour'),
        (KIND_BAD, 'Bad neighbour'),
    ]

    REASON_COMPETITION = 'competition'
    REASON_ALLELOPATHY = 'allelopathy'
    REASON_PEST_CONTROL = 'pest_control'
    REASON_SOIL = 'soil'
    REASON_SHARED_PESTS_DISEASES = 'shared_pests_diseases'
    REASON_OTHER = 'other'
    REASON_CHOICES = [
        (REASON_COMPETITION, 'Competition for space, light, water or nutrients'),
        (REASON_ALLELOPATHY, 'Inhibits the other plant'),
        (REASON_PEST_CONTROL, 'Repels or lures away pests'),
        (REASON_SOIL, 'Improves the soil'),
        (REASON_SHARED_PESTS_DISEASES, 'Shares pests or diseases'),
        (REASON_OTHER, 'Other'),
    ]

    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='crop_companions')
    crop = models.ForeignKey(Crop, on_delete=models.CASCADE, related_name='companion_relations')
    companion_crop = models.ForeignKey(
        Crop,
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name='companion_relations_as_partner',
    )
    companion_species = models.ForeignKey(
        'crops.CropSpecies',
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name='crop_companions',
        help_text='Flagged species group (Sammelart) targeted by this companion relation.',
    )
    companion_family = models.ForeignKey(
        'crops.PlantFamily',
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name='crop_companions',
    )
    companion_text = models.CharField(max_length=200, blank=True)
    kind = models.CharField(max_length=10, choices=KIND_CHOICES)
    reason = models.CharField(max_length=30, choices=REASON_CHOICES, default=REASON_OTHER)
    note = models.CharField(max_length=500, blank=True)
    notes = models.JSONField(default=dict, blank=True, help_text='Companion notes by language; no fallback between languages.')

    class Meta:
        ordering = ['crop_id', 'id']
        constraints = [
            models.CheckConstraint(
                condition=(
                    (
                        Q(companion_crop__isnull=False)
                        & Q(companion_species__isnull=True)
                        & Q(companion_family__isnull=True)
                        & Q(companion_text='')
                    )
                    | (
                        Q(companion_crop__isnull=True)
                        & Q(companion_species__isnull=False)
                        & Q(companion_family__isnull=True)
                        & Q(companion_text='')
                    )
                    | (
                        Q(companion_crop__isnull=True)
                        & Q(companion_species__isnull=True)
                        & Q(companion_family__isnull=False)
                        & Q(companion_text='')
                    )
                    | (
                        Q(companion_crop__isnull=True)
                        & Q(companion_species__isnull=True)
                        & Q(companion_family__isnull=True)
                        & ~Q(companion_text='')
                    )
                ),
                name='crop_companion_exactly_one_target',
            ),
            models.CheckConstraint(
                condition=Q(companion_crop__isnull=True) | Q(crop__lt=models.F('companion_crop')),
                name='crop_companion_pair_ordered',
            ),
            models.UniqueConstraint(
                fields=['crop', 'companion_crop'],
                condition=Q(companion_crop__isnull=False),
                name='unique_crop_companion_pair',
            ),
            models.UniqueConstraint(
                fields=['crop', 'companion_species'],
                condition=Q(companion_species__isnull=False),
                name='unique_crop_companion_species',
            ),
            models.UniqueConstraint(
                fields=['crop', 'companion_family'],
                condition=Q(companion_family__isnull=False),
                name='unique_crop_companion_family',
            ),
            models.UniqueConstraint(
                fields=['crop', 'companion_text'],
                condition=~Q(companion_text=''),
                name='unique_crop_companion_text',
            ),
        ]

    def __str__(self) -> str:
        target = (
            self.companion_crop
            or self.companion_species
            or self.companion_family_id
            or self.companion_text
        )
        return f"{self.crop} {self.kind} {target}"


class CropGrowingMethod(models.Model):
    """A named way of growing one crop, e.g. "Seed onion" or "Winter onion" (#2912).

    Optional. Each method has a cultivation type and its own timing windows
    (``CropTimingWindow.method``) and may override the crop's durations and
    spacing; an empty value uses the crop's. A plan that chooses a method
    resolves those values in this order: the plan's own value, the method's,
    the Sorte's, the general Kultur's (``farm/services/growing_methods.py``).
    Methods belong to a general Kultur or a crop without one; a linked Sorte
    offers the methods of its general Kultur. Project data only: never
    published to, synced with or compared against the crop library. Details:
    ``docs/growing-methods.md``.
    """

    MAX_NAME_LENGTH = 100

    crop = models.ForeignKey(Crop, on_delete=models.CASCADE, related_name='growing_methods')
    name = models.CharField(max_length=MAX_NAME_LENGTH)
    cultivation_type = models.CharField(
        max_length=30, choices=Crop.CULTIVATION_TYPE_CHOICES,
        help_text=(
            'pre_cultivation (transplanted; plans may also use bought-in young plants) '
            'or direct_sowing.'
        ),
    )
    growth_duration_days = models.PositiveIntegerField(
        null=True, blank=True,
        help_text=(
            'Days from planting to first harvest with this method; empty uses the crop value.'
        ),
    )
    harvest_duration_days = models.PositiveIntegerField(
        null=True, blank=True,
        help_text='Days from first to last harvest with this method; empty uses the crop value.',
    )
    propagation_duration_days = models.PositiveIntegerField(
        null=True, blank=True,
        help_text='Propagation days with this method; empty uses the crop value.',
    )
    row_spacing_m = models.FloatField(
        null=True, blank=True,
        help_text='Row spacing in meters with this method (SI); empty uses the crop value.',
    )
    distance_within_row_m = models.FloatField(
        null=True, blank=True,
        help_text=(
            'Distance within the row in meters with this method (SI); empty uses the crop value.'
        ),
    )
    position = models.PositiveSmallIntegerField(default=0, help_text='Order within the crop.')

    class Meta:
        ordering = ['crop_id', 'position', 'id']
        constraints = [
            models.CheckConstraint(
                condition=Q(cultivation_type__in=['pre_cultivation', 'direct_sowing']),
                name='crop_growing_method_cultivation_type_valid',
            ),
            models.CheckConstraint(
                condition=~Q(name=''), name='crop_growing_method_name_not_blank',
            ),
            models.CheckConstraint(
                condition=(Q(row_spacing_m__isnull=True) | Q(row_spacing_m__gte=0))
                & (Q(distance_within_row_m__isnull=True) | Q(distance_within_row_m__gte=0)),
                name='crop_growing_method_spacing_not_negative',
            ),
        ]

    def __str__(self) -> str:
        return f'{self.crop_id} {self.name}'


class CropTimingWindow(models.Model):
    """One propagation, sowing, transplanting or harvest window of a project crop.

    Stored in the unit it was entered in (thirds of a month or ISO weeks) and
    resolved to dates only for a concrete year, by
    ``farm/services/timing_windows.py``. A Sorte without own windows of a kind
    inherits that kind from its Kultur. ``environment`` limits a window to one
    final growing environment (the parcel values of #1075); empty means general,
    without restriction. Project data only: never published to, synced with or
    compared against the crop library. Details: ``docs/timing-windows.md``.

    A window with a ``method`` belongs to that growing method of the crop
    (#2912) and never counts among the crop's own windows.
    """

    KIND_PRE_CULTIVATION = 'pre_cultivation'
    KIND_DIRECT_SOWING = 'direct_sowing'
    KIND_PLANTING = 'planting'
    KIND_HARVEST = 'harvest'
    KIND_CHOICES = [
        (KIND_PRE_CULTIVATION, 'Pre-cultivation (Anzucht)'),
        (KIND_DIRECT_SOWING, 'Direct sowing'),
        (KIND_PLANTING, 'Planting out'),
        (KIND_HARVEST, 'Harvest reference'),
    ]
    UNIT_DECADE = 'decade'
    UNIT_ISO_WEEK = 'iso_week'
    UNIT_CHOICES = [
        (UNIT_DECADE, 'Thirds of a month'),
        (UNIT_ISO_WEEK, 'ISO calendar weeks'),
    ]

    crop = models.ForeignKey(Crop, on_delete=models.CASCADE, related_name='timing_windows')
    method = models.ForeignKey(
        CropGrowingMethod, on_delete=models.CASCADE, null=True, blank=True,
        related_name='timing_windows',
        help_text="Growing method of the same crop the window belongs to; empty = the crop's own.",
    )
    kind = models.CharField(max_length=20, choices=KIND_CHOICES)
    unit = models.CharField(max_length=10, choices=UNIT_CHOICES)
    start_month = models.PositiveSmallIntegerField(null=True, blank=True, help_text='Month 1-12 (unit decade).')
    start_decade = models.PositiveSmallIntegerField(
        null=True, blank=True,
        help_text='Third of the start month (unit decade): 1 = day 1-10, 2 = day 11-20, 3 = day 21 to month end.',
    )
    end_month = models.PositiveSmallIntegerField(null=True, blank=True, help_text='Month 1-12 (unit decade).')
    end_decade = models.PositiveSmallIntegerField(
        null=True, blank=True, help_text='Third of the end month (unit decade), as start_decade.',
    )
    start_week = models.PositiveSmallIntegerField(null=True, blank=True, help_text='ISO week 1-52 (unit iso_week).')
    end_week = models.PositiveSmallIntegerField(null=True, blank=True, help_text='ISO week 1-52 (unit iso_week).')
    environment = models.CharField(
        max_length=20, choices=CULTIVATION_ENVIRONMENT_CHOICES, null=True, blank=True,
        help_text=(
            'Final growing environment the window applies to, as on parcels '
            '(open_field, polytunnel, greenhouse); empty = general, no restriction. '
            'For Anzucht it is the environment the young plants are grown on in, '
            'not the nursery.'
        ),
    )
    position = models.PositiveSmallIntegerField(default=0, help_text='Order within the crop and kind.')

    class Meta:
        ordering = ['crop_id', 'position', 'id']
        constraints = [
            models.CheckConstraint(
                condition=Q(kind__in=['pre_cultivation', 'direct_sowing', 'planting', 'harvest']),
                name='crop_timing_window_kind_valid',
            ),
            models.CheckConstraint(
                condition=Q(environment__isnull=True)
                | Q(environment__in=['open_field', 'polytunnel', 'greenhouse']),
                name='crop_timing_window_environment_valid',
            ),
            models.CheckConstraint(
                condition=Q(unit__in=['decade', 'iso_week']),
                name='crop_timing_window_unit_valid',
            ),
            models.CheckConstraint(
                # NULL would pass a CHECK, so the unit's own fields are tested for it explicitly.
                condition=~Q(unit='decade') | (
                    Q(
                        start_month__isnull=False, end_month__isnull=False,
                        start_decade__isnull=False, end_decade__isnull=False,
                    )
                    & Q(start_month__gte=1, start_month__lte=12)
                    & Q(end_month__gte=1, end_month__lte=12)
                    & Q(start_decade__gte=1, start_decade__lte=3)
                    & Q(end_decade__gte=1, end_decade__lte=3)
                    & Q(start_week__isnull=True, end_week__isnull=True)
                ),
                name='crop_timing_window_decade_fields',
            ),
            models.CheckConstraint(
                condition=~Q(unit='iso_week') | (
                    Q(start_week__isnull=False, end_week__isnull=False)
                    & Q(start_week__gte=1, start_week__lte=52)
                    & Q(end_week__gte=1, end_week__lte=52)
                    & Q(start_month__isnull=True, end_month__isnull=True)
                    & Q(start_decade__isnull=True, end_decade__isnull=True)
                ),
                name='crop_timing_window_iso_week_fields',
            ),
        ]

    def __str__(self) -> str:
        return f'{self.crop_id} {self.kind} {self.unit} {self.environment or "general"}'
