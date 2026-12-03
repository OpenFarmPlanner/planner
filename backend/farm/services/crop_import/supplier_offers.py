"""Complete supplier offers and the seed-demand selection in portable crop files.

A portable row may carry ``supplier_offers`` (every offer of the crop with its
package sizes) and ``selected_supplier_name`` (the saved seed-demand selection
by supplier name; ``null`` is an explicit "none", an absent key leaves the
selection alone). See docs/supplier-seed-status.md for the merge rules: an
import adds and updates offers of the matched crop, an empty value never
clears a stored one, and target-only offers and packages are kept.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any

from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers
from rest_framework.exceptions import ValidationError

from farm.common.offer_pricing import MAX_PACKAGE_PRICE, normalize_offer_packages
from farm.history import (
    _entity_display_name,
    _entity_type_for,
    _serialize_instance,
    record_entity_revision,
)
from farm.models import Crop, CropSupplierData, EntityRevision, Project, Supplier
from farm.utils import normalize_supplier_name

SUPPLIER_OFFERS_KEY = 'supplier_offers'
SELECTED_SUPPLIER_KEY = 'selected_supplier_name'
INVALID_SUPPLIER_OFFERS = 'invalid_supplier_offers'
SUPPLIER_OFFER_CURRENCY_CONFLICT = 'supplier_offer_currency_conflict'
SELECTED_SUPPLIER_WITHOUT_OFFER = 'selected_supplier_without_offer'

# Offer values a file can carry, under their model field names.
OFFER_TEXT_FIELDS = (
    'supplier_product_name', 'supplier_product_url', 'supplier_url', 'source_url', 'notes',
)
OFFER_STATUS_FIELDS = ('seed_status', 'seed_exemption_status')
OFFER_VALUE_FIELDS = (
    *OFFER_TEXT_FIELDS, *OFFER_STATUS_FIELDS, 'germination_rate', 'package_currency', 'price',
)
# The portable name of the offer-level amount without package and currency.
LEGACY_PRICE_KEY = 'legacy_price'
PACKAGE_UNITS = ('g', 'seeds')
MAX_PACKAGE_SIZE = 1_000_000_000
MAX_OFFERS_PER_CROP = 200
MAX_PACKAGES_PER_OFFER = 200
PLACEHOLDER_HOMEPAGE = 'https://example.invalid'

PackageKey = tuple[str, float]


@dataclass(frozen=True)
class IncomingPackage:
    size_value: int | float
    size_unit: str
    price: str | None

    @property
    def key(self) -> PackageKey:
        return self.size_unit, float(self.size_value)

    def as_dict(self) -> dict[str, Any]:
        return {'size_value': self.size_value, 'size_unit': self.size_unit, 'price': self.price}


@dataclass(frozen=True)
class IncomingOffer:
    supplier_name: str
    normalized: str
    homepage_url: str
    values: dict[str, Any]
    packages: tuple[IncomingPackage, ...]


@dataclass(frozen=True)
class OfferImport:
    """What one row says about offers and the selection; ``None`` means "not stated"."""

    offers: tuple[IncomingOffer, ...] | None
    selection_given: bool
    selection_name: str | None

    @property
    def selection_normalized(self) -> str | None:
        return normalize_supplier_name(self.selection_name) if self.selection_name else None


@dataclass
class OfferChange:
    offer: IncomingOffer
    existing: CropSupplierData | None
    values: dict[str, Any] = field(default_factory=dict)
    added_packages: list[IncomingPackage] = field(default_factory=list)
    repriced_packages: list[tuple[dict[str, Any], IncomingPackage]] = field(default_factory=list)

    @property
    def changes_anything(self) -> bool:
        return self.existing is None or bool(
            self.values or self.added_packages or self.repriced_packages
        )


def _invalid(message: str) -> ValidationError:
    return ValidationError(message, code=INVALID_SUPPLIER_OFFERS)


def _is_empty(value: object) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def _offer_fields() -> dict[str, serializers.Field]:
    from farm.crops.serializers.suppliers import CropSupplierDataSerializer

    return CropSupplierDataSerializer().fields


def _clean_supplier_name(value: object) -> tuple[str, str]:
    if not isinstance(value, str) or not value.strip():
        raise _invalid('Each supplier offer needs a supplier name.')
    name_field = serializers.CharField(max_length=Supplier._meta.get_field('name').max_length)
    name = name_field.run_validation(' '.join(value.split()))
    normalized = normalize_supplier_name(name) or ''
    if not normalized or len(normalized) > Supplier._meta.get_field('name_normalized').max_length:
        raise _invalid('The supplier name is too long.')
    return name, normalized


def _clean_homepage(value: object) -> str:
    if _is_empty(value):
        return ''
    if not isinstance(value, str):
        raise _invalid('Enter the supplier homepage as a link.')
    homepage = value.strip()
    if not homepage.startswith(('http://', 'https://')):
        homepage = f'https://{homepage}'
    try:
        return serializers.URLField(max_length=200).run_validation(homepage)
    except ValidationError as error:
        raise _invalid('Enter a valid supplier homepage link.') from error


def _clean_value(name: str, value: object, fields: dict[str, serializers.Field]) -> Any:
    """The validated value, or ``None`` for an empty one (which never changes a stored value)."""
    if _is_empty(value):
        return None
    if name in OFFER_STATUS_FIELDS and value == 'unknown':
        return None
    if isinstance(value, str):
        value = value.strip()
    if name == 'package_currency' and isinstance(value, str):
        value = value.upper()
    try:
        cleaned = fields[name].run_validation(value)
    except ValidationError as error:
        raise _invalid(f'Invalid supplier offer value for {name}.') from error
    if name == 'germination_rate' and (not math.isfinite(cleaned) or not 0 <= cleaned <= 100):
        raise _invalid('Enter a germination rate from 0 to 100.')
    if name == 'price' and cleaned < 0:
        raise _invalid('Enter a non-negative legacy price.')
    return cleaned


def _clean_size(value: object) -> int | float:
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        raise _invalid('Enter a package size as a number.')
    try:
        number = float(value) if isinstance(value, str) else value
    except ValueError as error:
        raise _invalid('Enter a package size as a number.') from error
    if not math.isfinite(number) or not 0 < number <= MAX_PACKAGE_SIZE:
        raise _invalid('Enter a package size greater than zero.')
    return int(number) if float(number).is_integer() else float(number)


def _clean_price(value: object) -> str | None:
    if _is_empty(value):
        return None
    if isinstance(value, bool):
        raise _invalid('Enter a package price as a number.')
    try:
        amount = Decimal(str(value).strip())
    except InvalidOperation as error:
        raise _invalid('Enter a package price as a number.') from error
    if not amount.is_finite() or not 0 <= amount <= MAX_PACKAGE_PRICE:
        raise _invalid('Enter a non-negative package price.')
    return format(amount, 'f')


def _clean_packages(value: object, currency: str | None) -> tuple[IncomingPackage, ...]:
    if _is_empty(value):
        return ()
    if not isinstance(value, list) or len(value) > MAX_PACKAGES_PER_OFFER:
        raise _invalid('Provide the package sizes as a list.')
    packages: list[IncomingPackage] = []
    seen: set[PackageKey] = set()
    for item in value:
        if not isinstance(item, dict):
            raise _invalid('Each package size needs a size and a unit.')
        unit = item.get('size_unit')
        if unit not in PACKAGE_UNITS:
            raise _invalid('Package units are g or seeds.')
        package = IncomingPackage(
            _clean_size(item.get('size_value')), unit, _clean_price(item.get('price')),
        )
        if package.key in seen:
            raise _invalid('A package size occurs twice on one supplier offer.')
        seen.add(package.key)
        packages.append(package)
    try:
        # Validates the currency of priced packages and the price precision.
        normalized = normalize_offer_packages(
            [package.as_dict() for package in packages], currency or '',
        )
    except DjangoValidationError as error:
        raise _invalid('Priced packages need a valid offer currency and price.') from error
    return tuple(
        IncomingPackage(package.size_value, package.size_unit, entry['price'])
        for package, entry in zip(packages, normalized, strict=True)
    )


def _clean_offer(raw: object, fields: dict[str, serializers.Field]) -> IncomingOffer:
    if not isinstance(raw, dict):
        raise _invalid('Each supplier offer must be an object.')
    name, normalized = _clean_supplier_name(raw.get('supplier_name'))
    values: dict[str, Any] = {}
    for key in OFFER_VALUE_FIELDS:
        source_key = LEGACY_PRICE_KEY if key == 'price' else key
        cleaned = _clean_value(key, raw.get(source_key), fields)
        if cleaned is not None:
            values[key] = cleaned
    packages = _clean_packages(raw.get('packages'), values.get('package_currency'))
    return IncomingOffer(
        supplier_name=name, normalized=normalized,
        homepage_url=_clean_homepage(raw.get('supplier_homepage_url')),
        values=values, packages=packages,
    )


def read_offer_import(crop_data: dict) -> OfferImport | None:
    """Validate the row's offers and selection without changing the row or the database."""
    if SUPPLIER_OFFERS_KEY not in crop_data and SELECTED_SUPPLIER_KEY not in crop_data:
        return None
    offers: tuple[IncomingOffer, ...] | None = None
    if SUPPLIER_OFFERS_KEY in crop_data:
        raw_offers = crop_data[SUPPLIER_OFFERS_KEY]
        if raw_offers is None:
            raw_offers = []
        if not isinstance(raw_offers, list) or len(raw_offers) > MAX_OFFERS_PER_CROP:
            raise _invalid('Provide the supplier offers as a list.')
        fields = _offer_fields()
        cleaned = [_clean_offer(raw, fields) for raw in raw_offers]
        if len({offer.normalized for offer in cleaned}) != len(cleaned):
            raise _invalid('A supplier occurs twice in the offers of one crop.')
        offers = tuple(cleaned)
    selection_name: str | None = None
    selection_given = SELECTED_SUPPLIER_KEY in crop_data
    if selection_given and not _is_empty(crop_data[SELECTED_SUPPLIER_KEY]):
        selection_name, _normalized = _clean_supplier_name(crop_data[SELECTED_SUPPLIER_KEY])
    return OfferImport(
        offers=offers, selection_given=selection_given, selection_name=selection_name,
    )


def pop_offer_import(crop_data: dict) -> OfferImport | None:
    """Like :func:`read_offer_import`, then remove the keys the crop serializer must not see."""
    offer_import = read_offer_import(crop_data)
    crop_data.pop(SUPPLIER_OFFERS_KEY, None)
    crop_data.pop(SELECTED_SUPPLIER_KEY, None)
    return offer_import


def drop_superseded_supplier_inputs(crop_data: dict, offer_import: OfferImport | None) -> None:
    """A file stating the selection supersedes the retired legacy supplier inputs."""
    if offer_import is not None and offer_import.selection_given:
        crop_data.pop('supplier_name', None)
        crop_data.pop('supplier_id', None)


def _amount_equal(left: object, right: object) -> bool:
    try:
        return Decimal(str(left)) == Decimal(str(right))
    except (InvalidOperation, ValueError):
        return False


def _value_changes(existing: CropSupplierData, values: dict[str, Any]) -> dict[str, Any]:
    changes: dict[str, Any] = {}
    for key, value in values.items():
        current = getattr(existing, key)
        amount = key in ('price', 'germination_rate') and current is not None
        same = (
            _amount_equal(current, value) if amount
            else current == value
        )
        if not same:
            changes[key] = value
    return changes


def _existing_package_key(package: object) -> PackageKey | None:
    if not isinstance(package, dict):
        return None
    size, unit = package.get('size_value'), package.get('size_unit')
    if unit not in PACKAGE_UNITS or isinstance(size, bool) or not isinstance(size, int | float):
        return None
    return unit, float(size)


def _package_changes(change: OfferChange) -> None:
    current = change.existing.packaging_sizes if change.existing is not None else []
    by_key = {
        key: package for package in (current if isinstance(current, list) else [])
        if (key := _existing_package_key(package)) is not None
    }
    for package in change.offer.packages:
        existing = by_key.get(package.key)
        if existing is None:
            change.added_packages.append(package)
        elif package.price is not None and not (
            existing.get('price') is not None and _amount_equal(existing['price'], package.price)
        ):
            change.repriced_packages.append((existing, package))


def _check_currency(change: OfferChange) -> None:
    """Refuse a currency change that would reinterpret target-only package prices."""
    existing = change.existing
    new_currency = change.values.get('package_currency')
    if existing is None or not new_currency or not existing.package_currency:
        return
    incoming_priced = {
        package.key for package in change.offer.packages if package.price is not None
    }
    stranded = [
        package for package in existing.packaging_sizes or []
        if isinstance(package, dict) and package.get('price') is not None
        and _existing_package_key(package) not in incoming_priced
    ]
    if stranded:
        raise ValidationError(
            'The offer currency differs from the stored prices of other packages.',
            code=SUPPLIER_OFFER_CURRENCY_CONFLICT,
        )


def plan_offer_changes(crop: Crop | None, offers: tuple[IncomingOffer, ...]) -> list[OfferChange]:
    """One change per incoming offer; offers of the crop that the file omits stay untouched."""
    existing_by_name: dict[str, CropSupplierData] = {}
    if crop is not None and crop.pk is not None:
        existing_by_name = {
            offer.supplier.name_normalized: offer
            for offer in crop.supplier_data.select_related('supplier')
        }
    changes: list[OfferChange] = []
    for offer in offers:
        existing = existing_by_name.get(offer.normalized)
        change = OfferChange(offer=offer, existing=existing)
        change.values = offer.values if existing is None else _value_changes(existing, offer.values)
        _package_changes(change)
        _check_currency(change)
        changes.append(change)
    return changes


def _available_supplier_names(crop: Crop | None, offer_import: OfferImport) -> set[str]:
    names = {offer.normalized for offer in offer_import.offers or ()}
    if crop is not None and crop.pk is not None:
        names.update(crop.supplier_data.values_list('supplier__name_normalized', flat=True))
    return names


def check_selection(crop: Crop | None, offer_import: OfferImport) -> None:
    normalized = offer_import.selection_normalized
    if normalized and normalized not in _available_supplier_names(crop, offer_import):
        raise ValidationError(
            'The selected seed-demand supplier has no offer on this crop.',
            code=SELECTED_SUPPLIER_WITHOUT_OFFER,
        )


def _portable_value(value: Any) -> Any:
    return str(value) if isinstance(value, Decimal) else value


def offer_import_diff(crop: Crop, offer_import: OfferImport) -> list[dict[str, Any]]:
    """Preview entries for the offers, packages and selection a matched crop would change."""
    diff: list[dict[str, Any]] = []
    for change in plan_offer_changes(crop, offer_import.offers or ()):
        supplier = change.existing.supplier.name if change.existing else change.offer.supplier_name
        if change.existing is None:
            diff.append({
                'field': 'supplier_offer', 'action': 'add', 'supplier': supplier,
                'current': None, 'new': {
                    **{key: _portable_value(value) for key, value in change.offer.values.items()},
                    'packages': [package.as_dict() for package in change.offer.packages],
                },
            })
            continue
        for key, value in change.values.items():
            diff.append({
                'field': 'supplier_offer', 'action': 'update', 'supplier': supplier,
                'offer_field': key, 'current': _portable_value(getattr(change.existing, key)),
                'new': _portable_value(value),
            })
        currency = change.values.get('package_currency') or change.existing.package_currency
        for package in change.added_packages:
            diff.append({
                'field': 'supplier_offer', 'action': 'add_package', 'supplier': supplier,
                'currency': currency, 'current': None, 'new': package.as_dict(),
            })
        for existing, package in change.repriced_packages:
            diff.append({
                'field': 'supplier_offer', 'action': 'update_package', 'supplier': supplier,
                'currency': currency,
                'current': {**package.as_dict(), 'price': existing.get('price')},
                'new': package.as_dict(),
            })
    selection = _selection_diff(crop, offer_import)
    if selection is not None:
        diff.append(selection)
    return diff


def _selection_diff(crop: Crop, offer_import: OfferImport) -> dict[str, Any] | None:
    if not offer_import.selection_given:
        return None
    current = crop.selected_seed_demand_supplier
    current_normalized = current.name_normalized if current is not None else None
    if current_normalized == offer_import.selection_normalized:
        return None
    return {
        'field': 'selected_seed_demand_supplier',
        'current': current.name if current is not None else None,
        'new': offer_import.selection_name,
    }


def _record(project: Project, instance: Supplier | CropSupplierData, action: str) -> None:
    record_entity_revision(
        project=project, entity_type=_entity_type_for(instance), object_id=instance.pk,
        action=action, snapshot=_serialize_instance(instance),
        display_name=_entity_display_name(instance),
    )


def _resolve_supplier(project: Project, offer: IncomingOffer) -> Supplier:
    supplier = Supplier.objects.filter(project=project, name_normalized=offer.normalized).first()
    if supplier is not None:
        return supplier
    supplier = Supplier(project=project, name=offer.supplier_name, homepage_url=offer.homepage_url)
    try:
        supplier.full_clean(exclude=['slug', 'name_normalized', 'project'])
    except DjangoValidationError as error:
        raise _invalid('The supplier cannot be created from this file.') from error
    supplier.save()
    _record(project, supplier, EntityRevision.ACTION_CREATED)
    return supplier


def _packages_after(change: OfferChange) -> list[Any]:
    current = list(change.existing.packaging_sizes or []) if change.existing else []
    repriced = {id(existing): package for existing, package in change.repriced_packages}
    merged = [
        {**package, 'price': repriced[id(package)].price} if id(package) in repriced else package
        for package in current
    ]
    return merged + [package.as_dict() for package in change.added_packages]


def _save_offer(crop: Crop, change: OfferChange) -> None:
    project = crop.project
    values = dict(change.values)
    stored_currency = change.existing.package_currency if change.existing else ''
    currency = values.get('package_currency', stored_currency)
    if change.added_packages or change.repriced_packages or change.existing is None:
        try:
            values['packaging_sizes'] = normalize_offer_packages(
                _packages_after(change), currency or '',
            )
        except DjangoValidationError as error:
            raise _invalid('Priced packages need a valid offer currency and price.') from error
    if change.existing is None:
        supplier = _resolve_supplier(project, change.offer)
        offer = CropSupplierData.objects.create(
            project=project, crop=crop, supplier=supplier, supplier_name=supplier.name, **values,
        )
        _record(project, offer, EntityRevision.ACTION_CREATED)
        return
    offer = change.existing
    for key, value in values.items():
        setattr(offer, key, value)
    offer.save(update_fields=[*values, 'updated_at'])
    _record(project, offer, EntityRevision.ACTION_UPDATED)


def apply_offer_import(crop: Crop, offer_import: OfferImport) -> None:
    """Write the row's offers and selection inside the caller's row transaction."""
    for change in plan_offer_changes(crop, offer_import.offers or ()):
        if change.changes_anything:
            _save_offer(crop, change)
    if not offer_import.selection_given:
        return
    check_selection(crop, offer_import)
    normalized = offer_import.selection_normalized
    supplier = (
        Supplier.objects.get(project_id=crop.project_id, name_normalized=normalized)
        if normalized else None
    )
    if crop.selected_seed_demand_supplier_id != (supplier.pk if supplier else None):
        crop.selected_seed_demand_supplier = supplier
        crop.save(update_fields=['selected_seed_demand_supplier', 'updated_at'])


def offered_supplier_names(offer_import: OfferImport | None) -> set[str]:
    """Normalized names the offers cover, so names-only associations do not repeat them."""
    if offer_import is None or offer_import.offers is None:
        return set()
    return {offer.normalized for offer in offer_import.offers}
