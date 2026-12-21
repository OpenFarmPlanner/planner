"""Serializers for crop species changes (split, merge, swap; #2762).

Moderators only. Users are named by their public display name, never by email
or username.
"""

from __future__ import annotations

from typing import Any

from rest_framework import serializers

from accounts.public_identity import get_public_user_label
from crops.models import CropSpecies
from farm.models import CropSpeciesChange, CropSpeciesChangeEntry

_REASON_MAX_LENGTH = 2000


class CropSpeciesChangeCreateSerializer(serializers.Serializer):
    change_type = serializers.ChoiceField(choices=CropSpeciesChange.TYPE_CHOICES)
    input_species = serializers.ListField(
        child=serializers.IntegerField(min_value=1), allow_empty=False, max_length=50,
    )
    output_species = serializers.ListField(
        child=serializers.IntegerField(min_value=1), allow_empty=False, max_length=50,
    )
    reason = serializers.CharField(
        required=False, allow_blank=True, max_length=_REASON_MAX_LENGTH, default='',
    )


class CropSpeciesChangeUpdateSerializer(serializers.Serializer):
    input_species = serializers.ListField(
        child=serializers.IntegerField(min_value=1), allow_empty=False, max_length=50,
        required=False,
    )
    output_species = serializers.ListField(
        child=serializers.IntegerField(min_value=1), allow_empty=False, max_length=50,
        required=False,
    )
    reason = serializers.CharField(
        required=False, allow_blank=True, max_length=_REASON_MAX_LENGTH,
    )


class CropSpeciesChangeMappingSerializer(serializers.Serializer):
    public_crop = serializers.IntegerField(min_value=1)
    action = serializers.ChoiceField(
        choices=[('', 'Unmapped'), *CropSpeciesChangeEntry.ACTION_CHOICES], allow_blank=True,
    )
    target_species = serializers.IntegerField(min_value=1, required=False, allow_null=True)


class CropSpeciesChangeEntriesSerializer(serializers.Serializer):
    entries = CropSpeciesChangeMappingSerializer(many=True, max_length=1000)


def _user_label(user: Any) -> str | None:
    return (get_public_user_label(user) or None) if user is not None else None


class CropSpeciesChangeSerializer(serializers.ModelSerializer):
    """A change as the moderation list shows it.

    ``entry_counts`` comes from the view's context (one aggregate query per
    page); ``revert_blockers`` only on the detail view, where it is computed.
    """

    input_species = serializers.SerializerMethodField()
    output_species = serializers.SerializerMethodField()
    created_by = serializers.SerializerMethodField()
    committed_by = serializers.SerializerMethodField()
    reverted_by = serializers.SerializerMethodField()
    entry_counts = serializers.SerializerMethodField()
    revert_blockers = serializers.SerializerMethodField()

    class Meta:
        model = CropSpeciesChange
        fields = [
            'id',
            'change_type',
            'status',
            'reason',
            'input_species',
            'output_species',
            'created_by',
            'committed_by',
            'reverted_by',
            'created_at',
            'updated_at',
            'committed_at',
            'reverted_at',
            'entry_counts',
            'revert_blockers',
        ]
        read_only_fields = fields

    def _species(self, species: Any) -> list[dict[str, Any]]:
        language = self.context.get('language_code')
        rows: list[CropSpecies] = sorted(species.all(), key=lambda item: item.pk)
        return [
            {
                'id': item.pk,
                'name': item.name,
                'display_name': item.localized_name(language)[0],
                'status': item.status,
            }
            for item in rows
        ]

    def get_input_species(self, obj: CropSpeciesChange) -> list[dict[str, Any]]:
        return self._species(obj.input_species)

    def get_output_species(self, obj: CropSpeciesChange) -> list[dict[str, Any]]:
        return self._species(obj.output_species)

    def get_created_by(self, obj: CropSpeciesChange) -> str | None:
        return _user_label(obj.created_by)

    def get_committed_by(self, obj: CropSpeciesChange) -> str | None:
        return _user_label(obj.committed_by)

    def get_reverted_by(self, obj: CropSpeciesChange) -> str | None:
        return _user_label(obj.reverted_by)

    def get_entry_counts(self, obj: CropSpeciesChange) -> dict[str, int]:
        return self.context.get('entry_counts', {}).get(obj.pk, {})

    def get_revert_blockers(self, obj: CropSpeciesChange) -> list[dict[str, Any]] | None:
        return self.context.get('revert_blockers', {}).get(obj.pk)


class SpeciesChangeSuccessorSerializer(serializers.Serializer):
    """One output species a withdrawn entry points to."""

    crop_species_id = serializers.IntegerField()
    display_name = serializers.CharField(help_text='Species name in the request language.')
    public_crop_id = serializers.IntegerField(
        allow_null=True,
        help_text="The species' published general library entry, or null when it has none.",
    )


class SpeciesChangePointerSerializer(serializers.Serializer):
    """Where a library entry withdrawn by a committed crop species change went (#2762)."""

    change_id = serializers.IntegerField()
    change_type = serializers.ChoiceField(choices=CropSpeciesChange.TYPE_CHOICES)
    committed_at = serializers.DateTimeField(allow_null=True)
    successors = SpeciesChangeSuccessorSerializer(many=True)
