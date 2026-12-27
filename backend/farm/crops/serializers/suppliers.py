"""Serializers for suppliers and per-crop supplier data rows."""


import math
from decimal import Decimal
from typing import Any

from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction
from rest_framework import serializers

from farm.common.offer_pricing import normalize_offer_packages
from farm.common.serializer_fields import (
    _resolve_active_project_from_serializer,
    repeats_stored_value,
)
from farm.history.records import (
    _entity_display_name,
    _serialize_instance,
    internal_project_versions,
    record_entity_revision,
)
from farm.models import (
    CropSupplierData,
    EntityRevision,
    Project,
    Supplier,
)
from farm.services.suppliers import (
    SUPPLIER_DOMAINS_INVALID_MESSAGE,
    SUPPLIER_DOMAINS_LIST_MESSAGE,
    SUPPLIER_NAME_DUPLICATE_MESSAGE,
    SupplierPayloadError,
    normalize_supplier_homepage,
    normalize_supplier_input_name,
)
from farm.utils import normalize_supplier_name


class SupplierSerializer(serializers.ModelSerializer):
    created = serializers.BooleanField(read_only=True, default=False)
    homepage_url = serializers.CharField(
        required=False, allow_blank=True, max_length=Supplier.HOMEPAGE_URL_MAX_LENGTH,
    )

    def get_image_file(self, obj: Supplier) -> dict[str, int | str] | None:
        if not obj.image_file_id:
            return None
        return {
            'id': obj.image_file_id,
            'storage_path': obj.image_file.storage_path,
        }

    def validate_allowed_domains(self, value: Any) -> list[str]:
        if value is None:
            return []
        if not isinstance(value, list):
            raise serializers.ValidationError(SUPPLIER_DOMAINS_LIST_MESSAGE)
        normalized = Supplier.normalize_allowed_domains(value)
        invalid = [domain for domain in normalized if not Supplier._is_valid_domain(Supplier._normalize_domain(domain))]
        if invalid:
            raise serializers.ValidationError(SUPPLIER_DOMAINS_INVALID_MESSAGE)
        return normalized

    def validate_homepage_url(self, value: str) -> str:
        try:
            return normalize_supplier_homepage(value)
        except SupplierPayloadError as exc:
            raise serializers.ValidationError(exc.errors['homepage_url']) from exc

    def validate_name(self, value: str) -> str:
        try:
            name = normalize_supplier_input_name(value)
        except SupplierPayloadError as exc:
            raise serializers.ValidationError(exc.errors['name']) from exc
        project = _resolve_active_project_from_serializer(self)
        if project is None:
            return name
        normalized = normalize_supplier_name(name) or ''
        queryset = Supplier.objects.filter(project=project, name_normalized=normalized)
        if self.instance is not None:
            queryset = queryset.exclude(pk=self.instance.pk)
        if queryset.exists():
            raise serializers.ValidationError(SUPPLIER_NAME_DUPLICATE_MESSAGE)
        return name


    class Meta:
        model = Supplier
        fields = ['id', 'name', 'homepage_url', 'slug', 'allowed_domains', 'created_at', 'updated_at', 'created']
        read_only_fields = ['created_at', 'updated_at', 'slug']


def build_supplier_candidate(name: str, project: Project) -> Supplier:
    """The project's supplier of this name, or an unsaved one. Writes nothing."""
    normalized = normalize_supplier_name(name) or ''
    supplier = Supplier.objects.filter(project=project, name_normalized=normalized).first()
    if supplier is None:
        supplier = Supplier(
            name=name, name_normalized=normalized, project=project,
            homepage_url='https://example.invalid',
        )
        supplier.clean()
    return supplier


def save_supplier_candidate(candidate: Supplier) -> Supplier:
    """Store an implicitly named supplier and record its creation in project history.

    Call inside the transaction of the write that names the supplier; the
    revision stays internal to that write's history version.
    """
    if candidate.pk is not None:
        return candidate
    project = candidate.project
    try:
        with transaction.atomic():
            supplier, created = Supplier.objects.get_or_create(
                name_normalized=candidate.name_normalized, project=project,
                defaults={'name': candidate.name, 'homepage_url': candidate.homepage_url},
            )
    except IntegrityError as exc:
        supplier = Supplier.objects.filter(
            project=project, name_normalized=candidate.name_normalized,
        ).first()
        if supplier is None:
            raise serializers.ValidationError(
                {'supplier': 'Lieferant konnte nicht gespeichert werden.'},
            ) from exc
        created = False
    if created:
        with internal_project_versions():
            record_entity_revision(
                project=project, entity_type='supplier', object_id=supplier.pk,
                action=EntityRevision.ACTION_CREATED, snapshot=_serialize_instance(supplier),
                display_name=_entity_display_name(supplier),
            )
    return supplier


def _has_text_value(value: object) -> bool:
    return isinstance(value, str) and value.strip() != ''


def _supplier_data_payload_has_supplier(row: dict[str, object]) -> bool:
    return (
        row.get('supplier_id') is not None
        or row.get('supplier') is not None
        or _has_text_value(row.get('supplier_name_input'))
    )


def _supplier_data_payload_has_information(row: dict[str, object]) -> bool:
    return (
        _has_text_value(row.get('supplier_product_name'))
        or _has_text_value(row.get('supplier_product_url'))
        or _has_text_value(row.get('supplier_url'))
        or _has_text_value(row.get('notes'))
        or _has_text_value(row.get('source_url'))
        or row.get('germination_rate') is not None
        or row.get('price') is not None
        or bool(row.get('packaging_sizes'))
        or row.get('seed_status', 'unknown') != 'unknown'
        or row.get('seed_exemption_status', 'unknown') != 'unknown'
    )


def _is_empty_supplier_data_payload(row: dict[str, object]) -> bool:
    return not _supplier_data_payload_has_supplier(row) and not _supplier_data_payload_has_information(row)


class CropSupplierDataSerializer(serializers.ModelSerializer):
    supplier = SupplierSerializer(read_only=True)
    supplier_id = serializers.PrimaryKeyRelatedField(
        queryset=Supplier.objects.all(),
        source='supplier',
        write_only=True,
        required=False,
        allow_null=True,
    )
    supplier_name_input = serializers.CharField(write_only=True, required=False, allow_blank=True, allow_null=True)

    class Meta:
        model = CropSupplierData
        fields = [
            'id',
            'crop',
            'project',
            'supplier',
            'supplier_id',
            'supplier_name',
            'supplier_name_input',
            'supplier_url',
            'supplier_product_name',
            'supplier_product_url',
            'seed_status',
            'seed_exemption_status',
            'packaging_sizes',
            'package_currency',
            'germination_rate',
            'price',
            'notes',
            'source_url',
            'created_at',
            'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at', 'project']
        extra_kwargs = {
            'crop': {'required': False},
            'seed_status': {'required': False},
            'seed_exemption_status': {'required': False},
        }
        validators = []

    def validate_germination_rate(self, value):
        if self.instance is not None and value == self.instance.germination_rate:
            return value
        if value is not None and (not math.isfinite(value) or not 0 <= value <= 100):
            raise serializers.ValidationError('Enter a percentage from 0 to 100.')
        return value

    def validate_price(self, value: Decimal | None) -> Decimal | None:
        # Like the package prices (farm/common/offer_pricing.py); a stored legacy
        # value the request repeats unchanged still passes (#1252).
        if value is not None and value < 0 and not repeats_stored_value(self, 'price', value):
            raise serializers.ValidationError('Enter a non-negative package price.')
        return value

    def _normalize_package_pricing(self, attrs):
        if 'packaging_sizes' not in attrs and 'package_currency' not in attrs:
            return
        previous_packages = self.instance.packaging_sizes if self.instance else []
        previous_currency = self.instance.package_currency if self.instance else ''
        try:
            attrs['packaging_sizes'] = normalize_offer_packages(
                attrs.get('packaging_sizes', previous_packages),
                attrs.get('package_currency', previous_currency),
                previous_packages,
            )
        except ValidationError as exc:
            raise serializers.ValidationError({'packaging_sizes': exc.messages}) from exc

    def _resolve_crop_for_validation(self, attrs):
        crop = attrs.get('crop')
        if crop is not None:
            return crop
        if self.instance is not None:
            return self.instance.crop
        return self.context.get('parent_crop')

    def _validate_unique_crop_supplier(self, attrs):
        if self.context.get('defer_supplier_uniqueness'):
            return
        crop = self._resolve_crop_for_validation(attrs)
        supplier = attrs.get('supplier') or (self.instance.supplier if self.instance is not None else None)
        if crop is None or supplier is None or supplier.pk is None:
            return

        queryset = CropSupplierData.objects.filter(crop=crop, supplier=supplier)
        if self.instance is not None:
            queryset = queryset.exclude(pk=self.instance.pk)
        if queryset.exists():
            raise serializers.ValidationError({
                'supplier_id': 'supplier_data_duplicate',
            })

    def validate(self, attrs):
        attrs = super().validate(attrs)
        raw_initial_data = getattr(self, 'initial_data', None)
        if isinstance(raw_initial_data, dict) and 'thousand_kernel_weight_g' in raw_initial_data:
            raise serializers.ValidationError({
                'thousand_kernel_weight_g': 'supplier_specific_tkg_unsupported',
            })
        project = _resolve_active_project_from_serializer(self)
        crop = self._resolve_crop_for_validation(attrs)
        supplier = attrs.get('supplier') if 'supplier' in attrs else (self.instance.supplier if self.instance is not None else None)
        if project is not None and crop is not None and crop.project_id != project.id:
            raise serializers.ValidationError({'crop': 'crop_project_mismatch'})
        if project is not None and supplier is not None and supplier.project_id != project.id:
            raise serializers.ValidationError({'supplier_id': 'supplier_project_mismatch'})
        self._normalize_package_pricing(attrs)
        supplier_name_input = attrs.pop('supplier_name_input', None)
        if not attrs.get('supplier') and supplier_name_input:
            if project is None:
                raise serializers.ValidationError({'supplier': 'Supplier is required.'})
            attrs['supplier'] = build_supplier_candidate(supplier_name_input, project)
            attrs['supplier_name'] = attrs['supplier'].name

        supplier = attrs.get('supplier') if 'supplier' in attrs else (self.instance.supplier if self.instance is not None else None)
        if supplier is None:
            raise serializers.ValidationError({
                'supplier_id': 'supplier_data_missing_supplier',
            })

        self._validate_unique_crop_supplier(attrs)
        return attrs

    def create(self, validated_data: dict[str, Any]) -> CropSupplierData:
        with transaction.atomic():
            self._save_named_supplier(validated_data)
            return super().create(validated_data)

    def update(
        self, instance: CropSupplierData, validated_data: dict[str, Any],
    ) -> CropSupplierData:
        with transaction.atomic():
            self._save_named_supplier(validated_data)
            return super().update(instance, validated_data)

    def _save_named_supplier(self, validated_data: dict[str, Any]) -> None:
        """Store the supplier an offer names before the offer refers to it."""
        supplier = validated_data.get('supplier')
        if supplier is None or supplier.pk is not None:
            return
        supplier = save_supplier_candidate(supplier)
        validated_data['supplier'] = supplier
        validated_data['supplier_name'] = supplier.name
