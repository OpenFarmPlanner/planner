import json
from pathlib import Path

from django.test import SimpleTestCase, TestCase

EXCHANGE_IDENTITY_FIXTURE = (
    Path(__file__).resolve().parents[3] / 'tests' / 'fixtures' / 'crop_exchange_identity.json'
)


class NormalizationUtilsTest(TestCase):
    """Tests for text normalization utilities."""
    
    def test_normalize_text_basic(self):
        """Test basic text normalization."""
        from farm.utils import normalize_text
        
        self.assertEqual(normalize_text("  Hello World  "), "hello world")
        self.assertEqual(normalize_text("UPPERCASE"), "uppercase")
        self.assertEqual(normalize_text("Multiple   Spaces"), "multiple spaces")
    
    def test_normalize_text_edge_cases(self):
        """Test edge cases for text normalization."""
        from farm.utils import normalize_text
        
        self.assertIsNone(normalize_text(None))
        self.assertIsNone(normalize_text(""))
        self.assertIsNone(normalize_text("   "))
        self.assertEqual(normalize_text("abc"), "abc")
    
    def test_normalize_supplier_name_basic(self):
        """Test supplier name normalization."""
        from farm.utils import normalize_supplier_name
        
        self.assertEqual(normalize_supplier_name("ACME Seeds"), "acme seeds")
        self.assertEqual(normalize_supplier_name("  Green Inc.  "), "green")
    
    def test_normalize_supplier_name_legal_suffixes(self):
        """Test that legal suffixes are removed."""
        from farm.utils import normalize_supplier_name
        
        self.assertEqual(normalize_supplier_name("Farm GmbH"), "farm")
        self.assertEqual(normalize_supplier_name("Seeds KG"), "seeds")
        self.assertEqual(normalize_supplier_name("Company OG"), "company")
        self.assertEqual(normalize_supplier_name("Business Ltd."), "business")
        self.assertEqual(normalize_supplier_name("Corp Inc"), "corp")
        self.assertEqual(normalize_supplier_name("Trade AG"), "trade")
        self.assertEqual(normalize_supplier_name("Partners GbR"), "partners")
        self.assertEqual(normalize_supplier_name("Seeds Co. KG"), "seeds")


class CropExchangeIdentityFixtureTest(SimpleTestCase):
    """The workbook import (crops/exchangeIdentity.ts) matches names like the backend."""

    def test_shared_fixture_cases(self) -> None:
        from farm.utils import normalize_supplier_name, normalize_text

        fixture = json.loads(EXCHANGE_IDENTITY_FIXTURE.read_text(encoding='utf-8'))
        normalizers = (
            (normalize_text, fixture['text']),
            (normalize_supplier_name, fixture['supplier']),
        )
        for normalize, cases in normalizers:
            for value, expected in cases:
                with self.subTest(normalize=normalize.__name__, value=value):
                    self.assertEqual(normalize(value) or '', expected)


class EnumNormalizationTest(TestCase):
    """Tests for enum normalization helpers."""

    def test_cultivation_type_maps_pflanzung_to_pre_cultivation(self):
        from farm.enum_normalization import normalize_choice_value

        self.assertEqual(
            normalize_choice_value('cultivation_type', 'Pflanzung'),
            'pre_cultivation',
        )

    def test_cultivation_type_maps_direktsaat(self):
        from farm.enum_normalization import normalize_choice_value

        self.assertEqual(
            normalize_choice_value('cultivation_type', 'Direktsaat'),
            'direct_sowing',
        )
