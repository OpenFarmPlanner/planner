"""Supplier workflows: creation validation, delete-usage analysis, unlink/restore.

Business logic for the supplier endpoints; the viewset only parses requests,
wraps transactions/revision recording, and maps domain errors to responses.
"""

from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Protocol

from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import URLValidator
from django.db import IntegrityError, models, transaction

from farm.common.offer_pricing import normalize_offer_packages, validate_currency_code
from farm.models import Crop, CropSupplierData, EntityRevision, Project, Supplier
from farm.utils import normalize_supplier_name

SUPPLIER_NAME_REQUIRED_MESSAGE = 'Dieses Feld ist erforderlich.'
SUPPLIER_LENGTH_MESSAGE = 'Ensure this field has no more than {limit} characters.'
SUPPLIER_HOMEPAGE_INVALID_MESSAGE = 'Bitte geben Sie eine gültige URL ein.'
SUPPLIER_DOMAINS_LIST_MESSAGE = 'Bitte geben Sie eine Liste von Domains an.'
SUPPLIER_DOMAINS_INVALID_MESSAGE = 'Domains müssen gültige Hostnamen ohne Schema oder Pfad sein.'
SUPPLIER_NAME_DUPLICATE_MESSAGE = 'Ein Lieferant mit diesem Namen existiert bereits.'


class SupplierPayloadError(Exception):
    """A supplier payload failed field validation; `errors` maps field -> messages."""

    def __init__(self, errors: dict[str, list[str]]):
        super().__init__(str(errors))
        self.errors = errors


class DuplicateSupplierNameError(Exception):
    """A supplier with the same normalized name already exists in the project."""


class SupplierRestoreConflictError(Exception):
    """The supplier id from the undo payload is already in use."""


class SupplierRestoreFailedError(Exception):
    """The restore transaction failed (integrity or value error)."""


def build_delete_usage(supplier: Supplier) -> dict[str, int | bool | list[int]]:
    """Summarize which crops/rows still reference the supplier."""
    supplier_crop_ids = set(
        Crop.objects.filter(
            project=supplier.project,
            deleted_at__isnull=True,
            supplier=supplier,
        ).values_list('id', flat=True)
    )
    seed_demand_crop_ids = set(
        Crop.objects.filter(
            project=supplier.project,
            deleted_at__isnull=True,
            selected_seed_demand_supplier=supplier,
        ).values_list('id', flat=True)
    )
    supplier_data_crop_ids = set(
        CropSupplierData.objects.filter(
            project=supplier.project,
            supplier=supplier,
            crop__deleted_at__isnull=True,
        ).values_list('crop_id', flat=True)
    )
    supplier_data_rows = CropSupplierData.objects.filter(
        project=supplier.project,
        supplier=supplier,
        crop__deleted_at__isnull=True,
    ).count()
    total_crop_ids = supplier_crop_ids | seed_demand_crop_ids | supplier_data_crop_ids

    return {
        'can_delete': len(total_crop_ids) == 0 and supplier_data_rows == 0,
        'crop_count': len(supplier_crop_ids),
        'seed_demand_crop_count': len(seed_demand_crop_ids),
        'supplier_data_crop_count': len(supplier_data_crop_ids),
        'supplier_data_count': supplier_data_rows,
        'total_crop_count': len(total_crop_ids),
        'crop_ids': sorted(total_crop_ids),
    }


def build_delete_undo_payload(supplier: Supplier) -> dict[str, object]:
    """Capture everything needed to undo an unlink-and-delete of the supplier."""
    supplier_crops = list(
        Crop.all_objects.filter(project=supplier.project, supplier=supplier).values_list('id', flat=True)
    )
    seed_demand_crops = list(
        Crop.all_objects.filter(
            project=supplier.project,
            selected_seed_demand_supplier=supplier,
        ).values_list('id', flat=True)
    )
    supplier_data_rows = []
    for row in CropSupplierData.objects.filter(project=supplier.project, supplier=supplier):
        supplier_data_rows.append({
            'id': row.id,
            'crop_id': row.crop_id,
            'supplier_name': row.supplier_name,
            'supplier_url': row.supplier_url,
            'supplier_product_name': row.supplier_product_name,
            'supplier_product_url': row.supplier_product_url,
            'seed_status': row.seed_status,
            'seed_exemption_status': row.seed_exemption_status,
            'packaging_sizes': row.packaging_sizes,
            'package_currency': row.package_currency,
            'thousand_kernel_weight_g': (
                str(row.thousand_kernel_weight_g)
                if row.thousand_kernel_weight_g is not None
                else None
            ),
            'germination_rate': row.germination_rate,
            'price': str(row.price) if row.price is not None else None,
            'notes': row.notes,
            'source_url': row.source_url,
        })

    return {
        'supplier': {
            'id': supplier.id,
            'name': supplier.name,
            'homepage_url': supplier.homepage_url,
            'slug': supplier.slug,
            'allowed_domains': supplier.allowed_domains,
        },
        'crop_ids': supplier_crops,
        'seed_demand_crop_ids': seed_demand_crops,
        'supplier_data': supplier_data_rows,
    }


class SupplierRelationRecorder(Protocol):
    def __call__(
        self, instance: Crop | CropSupplierData, action: str, /, *,
        changed_fields: list[str] | None = None,
    ) -> None: ...


def _set_crop_supplier_references(
    project: Project,
    references: dict[str, models.QuerySet[Crop]],
    supplier: Supplier | None,
    record_related: SupplierRelationRecorder | None,
) -> int:
    changed_fields: dict[int, list[str]] = defaultdict(list)
    for field, crops in references.items():
        changed_ids = list(crops.values_list('pk', flat=True))
        if changed_ids:
            crops.update(**{field: supplier})
        for pk in changed_ids:
            changed_fields[pk].append(f'{field}_id')
    if record_related and changed_fields:
        for crop in Crop.all_objects.filter(project=project, pk__in=changed_fields).iterator():
            record_related(
                crop, EntityRevision.ACTION_UPDATED, changed_fields=changed_fields[crop.pk],
            )
    return len(changed_fields)


def unlink_supplier_references(
    supplier: Supplier, *, record_related: SupplierRelationRecorder | None = None,
) -> None:
    """Detach all crop references to the supplier and drop its data rows."""
    crops = Crop.all_objects.filter(project=supplier.project)
    _set_crop_supplier_references(supplier.project, {
        'supplier': crops.filter(supplier=supplier),
        'selected_seed_demand_supplier': crops.filter(selected_seed_demand_supplier=supplier),
    }, None, record_related)
    offers = CropSupplierData.objects.filter(project=supplier.project, supplier=supplier)
    if record_related:
        for offer in offers.select_related('crop').iterator():
            record_related(offer, EntityRevision.ACTION_DELETED)
    offers.delete()


@dataclass
class SupplierRestoreResult:
    supplier: Supplier
    restored_crop_count: int
    restored_supplier_data_count: int


def restore_unlinked_supplier(
    *,
    project: Project,
    payload: dict,
    record_restore: Callable[[Supplier], None],
    record_related: SupplierRelationRecorder | None = None,
) -> SupplierRestoreResult:
    """Recreate a supplier (with its original id) from an unlink-and-delete undo payload.

    `record_restore` is invoked inside the restore transaction so a failing
    revision write rolls the whole restore back, matching the previous inline
    behavior.
    """
    supplier_payload = payload.get('supplier')
    if not isinstance(supplier_payload, dict):
        raise SupplierPayloadError({'supplier': ['Supplier restore data is required.']})

    supplier_id = supplier_payload.get('id')
    if not isinstance(supplier_id, int):
        raise SupplierPayloadError({'supplier': ['Supplier id is required.']})
    if Supplier.objects.filter(project=project, pk=supplier_id).exists():
        raise SupplierRestoreConflictError()

    crop_ids = [item for item in payload.get('crop_ids', []) if isinstance(item, int)]
    seed_demand_crop_ids = [
        item for item in payload.get('seed_demand_crop_ids', []) if isinstance(item, int)
    ]
    supplier_data_rows = payload.get('supplier_data', [])
    if not isinstance(supplier_data_rows, list):
        supplier_data_rows = []

    try:
        with transaction.atomic():
            supplier = Supplier.objects.create(
                id=supplier_id,
                project=project,
                name=str(supplier_payload.get('name') or ''),
                homepage_url=str(supplier_payload.get('homepage_url') or ''),
                slug=str(supplier_payload.get('slug') or ''),
                allowed_domains=supplier_payload.get('allowed_domains') or [],
            )
            crops = Crop.all_objects.filter(project=project)
            restored_crop_count = _set_crop_supplier_references(project, {
                'supplier': crops.filter(pk__in=crop_ids),
                'selected_seed_demand_supplier': crops.filter(pk__in=seed_demand_crop_ids),
            }, supplier, record_related)

            restored_supplier_data_count = 0
            for row_payload in supplier_data_rows:
                offer = _restore_supplier_data_row(project, supplier, row_payload)
                if offer is None:
                    continue
                restored_supplier_data_count += 1
                if record_related:
                    action = (
                        EntityRevision.ACTION_CREATED if row_payload.get('id') is None
                        else EntityRevision.ACTION_RESTORED
                    )
                    record_related(offer, action)

            record_restore(supplier)
    except (DjangoValidationError, IntegrityError, InvalidOperation, ValueError) as exc:
        raise SupplierRestoreFailedError() from exc

    return SupplierRestoreResult(
        supplier=supplier,
        restored_crop_count=restored_crop_count,
        restored_supplier_data_count=restored_supplier_data_count,
    )


def _choice_or_unknown(value: object, choices: type[models.TextChoices]) -> str:
    """Return value if it is a valid choice, else 'unknown' (undo payloads come from the client)."""
    return value if isinstance(value, str) and value in choices.values else 'unknown'


def _restore_supplier_data_row(
    project: Project, supplier: Supplier, row_payload: object,
) -> CropSupplierData | None:
    """Recreate one CropSupplierData row from the undo payload; skip invalid rows."""
    if not isinstance(row_payload, dict):
        return None
    row_id = row_payload.get('id')
    if row_id is not None and (type(row_id) is not int or row_id <= 0):
        return None
    crop_id = row_payload.get('crop_id')
    if not isinstance(crop_id, int):
        return None
    if not Crop.all_objects.filter(project=project, pk=crop_id).exists():
        return None
    currency = str(row_payload.get('package_currency') or '')
    if currency:
        validate_currency_code(currency)
    packages = normalize_offer_packages(row_payload.get('packaging_sizes') or [], currency)
    return CropSupplierData.objects.create(
        id=row_id,
        crop_id=crop_id,
        supplier=supplier,
        project=project,
        supplier_name=str(row_payload.get('supplier_name') or ''),
        supplier_url=str(row_payload.get('supplier_url') or ''),
        supplier_product_name=str(row_payload.get('supplier_product_name') or ''),
        supplier_product_url=str(row_payload.get('supplier_product_url') or ''),
        seed_status=_choice_or_unknown(row_payload.get('seed_status'), CropSupplierData.SeedStatus),
        seed_exemption_status=_choice_or_unknown(
            row_payload.get('seed_exemption_status'), CropSupplierData.SeedExemptionStatus,
        ),
        packaging_sizes=packages,
        package_currency=currency,
        thousand_kernel_weight_g=(
            Decimal(str(row_payload['thousand_kernel_weight_g']))
            if row_payload.get('thousand_kernel_weight_g') is not None
            else None
        ),
        germination_rate=row_payload.get('germination_rate'),
        price=(
            Decimal(str(row_payload['price']))
            if row_payload.get('price') is not None
            else None
        ),
        notes=str(row_payload.get('notes') or ''),
        source_url=str(row_payload.get('source_url') or ''),
    )


def normalize_supplier_input_name(value: object) -> str:
    name = value.strip() if isinstance(value, str) else ''
    if not name:
        raise SupplierPayloadError({'name': [SUPPLIER_NAME_REQUIRED_MESSAGE]})
    if len(name) > Supplier.NAME_MAX_LENGTH:
        message = SUPPLIER_LENGTH_MESSAGE.format(limit=Supplier.NAME_MAX_LENGTH)
        raise SupplierPayloadError({'name': [message]})
    return name


def normalize_supplier_homepage(value: object) -> str:
    if value is None:
        return ''
    if not isinstance(value, str):
        raise SupplierPayloadError({'homepage_url': [SUPPLIER_HOMEPAGE_INVALID_MESSAGE]})
    homepage_url = value.strip()
    if not homepage_url:
        return ''
    if not homepage_url.lower().startswith(('http://', 'https://')):
        homepage_url = f'https://{homepage_url}'
    if len(homepage_url) > Supplier.HOMEPAGE_URL_MAX_LENGTH:
        message = SUPPLIER_LENGTH_MESSAGE.format(limit=Supplier.HOMEPAGE_URL_MAX_LENGTH)
        raise SupplierPayloadError({'homepage_url': [message]})
    try:
        URLValidator(schemes=['http', 'https'])(homepage_url)
    except DjangoValidationError:
        raise SupplierPayloadError({'homepage_url': [SUPPLIER_HOMEPAGE_INVALID_MESSAGE]}) from None
    return homepage_url


def normalize_new_supplier_payload(
    *,
    name: object,
    homepage_url: object,
    allowed_domains: object,
) -> dict[str, object]:
    """Validate and normalize the create-supplier fields."""
    name = normalize_supplier_input_name(name)
    homepage_url = normalize_supplier_homepage(homepage_url)

    if allowed_domains and not isinstance(allowed_domains, list):
        raise SupplierPayloadError({'allowed_domains': [SUPPLIER_DOMAINS_LIST_MESSAGE]})
    if allowed_domains:
        normalized_domains = Supplier.normalize_allowed_domains(allowed_domains)
        invalid = [domain for domain in normalized_domains if not Supplier._is_valid_domain(Supplier._normalize_domain(domain))]
        if invalid:
            raise SupplierPayloadError({
                'allowed_domains': [
                    f'Ungültige Domain(s): {", ".join(invalid)}. {SUPPLIER_DOMAINS_INVALID_MESSAGE}'
                ],
            })

    return {
        'name': name,
        'homepage_url': homepage_url,
        'allowed_domains': Supplier.normalize_allowed_domains(allowed_domains) if isinstance(allowed_domains, list) else [],
    }


def create_supplier(*, project, name: str, homepage_url: str, allowed_domains: list) -> Supplier:
    """Create a supplier, rejecting normalized duplicate names within the project."""
    normalized = normalize_supplier_name(name) or ''

    # Check normalized duplicates before relying on the database constraint.
    if Supplier.objects.filter(project=project, name_normalized=normalized).exists():
        raise DuplicateSupplierNameError()

    try:
        with transaction.atomic():
            return Supplier.objects.create(
                name=name,
                homepage_url=homepage_url,
                allowed_domains=allowed_domains,
                project=project,
            )
    except IntegrityError as exc:
        if Supplier.objects.filter(project=project, name_normalized=normalized).exists():
            raise DuplicateSupplierNameError() from exc
        raise
