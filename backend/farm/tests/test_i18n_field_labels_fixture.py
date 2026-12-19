"""Pin backend-driven field lists to tests/fixtures/i18n_field_labels.json.

Frontend tests read the same fixture to guarantee every public-crop comparison
field and user-facing crop history field resolves to a real translation key.
"""

from __future__ import annotations

import json
from pathlib import Path

from django.test import SimpleTestCase

from farm.history.records import _ENTITY_HISTORY_IGNORED_FIELDS
from farm.models import Crop, CropLoss
from farm.services.public_crops import (
    COMPANIONS_FIELD,
    CROP_COPY_FIELDS,
    PUBLIC_CROP_EDITABLE_FIELDS,
)

FIXTURE_PATH = Path(__file__).resolve().parents[3] / 'tests' / 'fixtures' / 'i18n_field_labels.json'


class I18nFieldLabelsFixtureTest(SimpleTestCase):
    def setUp(self) -> None:
        self.fixture = json.loads(FIXTURE_PATH.read_text(encoding='utf-8'))

    def test_public_crop_field_lists_match_backend_constants(self) -> None:
        self.assertEqual(
            self.fixture['public_crop_editable_fields'],
            sorted(PUBLIC_CROP_EDITABLE_FIELDS),
        )
        self.assertEqual(
            self.fixture['crop_copy_fields'],
            sorted(CROP_COPY_FIELDS),
        )
        self.assertEqual(
            self.fixture['public_crop_extra_compared_fields'],
            [COMPANIONS_FIELD],
        )

    def test_crop_history_fields_partition_all_non_ignored_crop_columns(self) -> None:
        labeled = set(self.fixture['crop_history_fields'])
        internal = set(self.fixture['crop_history_internal_fields'])
        self.assertEqual(
            labeled & internal,
            set(),
            'A crop field cannot be both labeled and internal.',
        )
        expected = {
            field.attname
            for field in Crop._meta.concrete_fields
            if field.attname not in _ENTITY_HISTORY_IGNORED_FIELDS
        }
        self.assertEqual(
            labeled | internal,
            expected,
            (
                'Add new Crop columns to tests/fixtures/i18n_field_labels.json '
                '(and historyFieldLabels.ts if user-facing).'
            ),
        )

    def test_crop_loss_history_fields_exist_on_model(self) -> None:
        concrete = {
            field.attname
            for field in CropLoss._meta.concrete_fields
            if field.attname not in _ENTITY_HISTORY_IGNORED_FIELDS
        }
        self.assertTrue(
            set(self.fixture['crop_loss_history_fields']).issubset(concrete),
        )
