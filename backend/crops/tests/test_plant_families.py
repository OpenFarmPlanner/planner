"""The vascular plant-family catalogue, idempotent sync, and mapping rules."""

import importlib.util
from io import StringIO
from pathlib import Path

from django.core.management import call_command
from django.test import SimpleTestCase, TestCase

from crops.models import PlantFamily, PlantFamilyTranslation
from crops.plant_families import (
    COMMON_PLANT_FAMILY_NAMES,
    LEGACY_PLANT_FAMILY_NAMES,
    PLANT_FAMILY_SEED_DATA,
    VASCULAR_PLANT_FAMILY_DATA,
    coerce_plant_family_key,
    load_plant_family_default_breaks,
    load_vascular_plant_family_source,
    resolve_plant_family_key,
    sync_vascular_plant_families,
)

EXPECTED_LEGACY_SEED = {
    'Brassicaceae': ('Kreuzblütler', 4),
    'Solanaceae': ('Nachtschattengewächse', 3),
    'Apiaceae': ('Doldenblütler', 3),
    'Amaryllidaceae': ('Lauchgewächse', 3),
    'Fabaceae': ('Hülsenfrüchtler', 3),
    'Amaranthaceae': ('Fuchsschwanzgewächse', 3),
    'Cucurbitaceae': ('Kürbisgewächse', 2),
    'Asteraceae': ('Korbblütler', 2),
    'Poaceae': ('Süßgräser', None),
    'Lamiaceae': ('Lippenblütler', None),
    'Caprifoliaceae': ('Geißblattgewächse (Feldsalat)', None),
    'Boraginaceae': ('Raublattgewächse', None),
    'Polygonaceae': ('Knöterichgewächse', None),
    'Malvaceae': ('Malvengewächse', None),
    'Montiaceae': ('Quellkrautgewächse', None),
    'Tropaeolaceae': ('Kapuzinerkressengewächse', None),
}


class PlantFamilyCatalogueValidationTest(SimpleTestCase):
    def test_committed_wfo_catalogue_passes_validator_script(self):
        script_path = (
            Path(__file__).resolve().parents[3] / 'scripts' / 'extract_wfo_plant_families.py'
        )
        spec = importlib.util.spec_from_file_location('extract_wfo_plant_families', script_path)
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)

        payload = load_vascular_plant_family_source()
        self.assertEqual(module.validate_catalogue_payload(payload), [])
        self.assertEqual(payload['source']['license'], 'CC0-1.0')
        self.assertEqual(payload['source']['version'], '2026-06')
        self.assertEqual(payload['source']['total_families'], 496)

    def test_vascular_catalogue_excludes_synonyms_and_non_vascular_taxa(self):
        names = {entry.botanical_name for entry in VASCULAR_PLANT_FAMILY_DATA}
        self.assertEqual(len(names), len(VASCULAR_PLANT_FAMILY_DATA))
        # Required vascular groups: angiosperms, gymnosperms, ferns, lycophytes.
        for accepted in (
            'Aizoaceae',
            'Portulacaceae',
            'Rosaceae',
            'Polypodiaceae',
            'Pteridaceae',
            'Dryopteridaceae',
            'Equisetaceae',
            'Lycopodiaceae',
            'Pinaceae',
            'Ginkgoaceae',
            'Cycadaceae',
        ):
            self.assertIn(accepted, names)
        # Historical synonym duplicates must not appear as separate families.
        synonyms = (
            'Cruciferae',
            'Umbelliferae',
            'Leguminosae',
            'Compositae',
            'Alliaceae',
            'Valerianaceae',
        )
        for synonym in synonyms:
            self.assertNotIn(synonym, names)
        # Non-vascular bryophyte families must be excluded.
        for bryophyte in ('Sphagnaceae', 'Bryaceae', 'Marchantiaceae', 'Anthocerotaceae'):
            self.assertNotIn(bryophyte, names)

    def test_non_legacy_families_have_unknown_rotation_defaults(self):
        for entry in VASCULAR_PLANT_FAMILY_DATA:
            if entry.botanical_name not in LEGACY_PLANT_FAMILY_NAMES:
                self.assertIsNone(entry.default_rotation_break_years, entry.botanical_name)


class PlantFamilyResolverTest(SimpleTestCase):
    def test_legacy_seed_data_matches_the_original_sixteen(self):
        seeded = {
            seed.botanical_name: (seed.names['de'], seed.default_rotation_break_years)
            for seed in PLANT_FAMILY_SEED_DATA
        }
        self.assertEqual(seeded, EXPECTED_LEGACY_SEED)
        for seed in PLANT_FAMILY_SEED_DATA:
            self.assertTrue(seed.names.get('en'), seed.botanical_name)

    def test_every_botanical_name_and_translation_resolves_unambiguously(self):
        for entry in VASCULAR_PLANT_FAMILY_DATA:
            for spelling in (entry.botanical_name, *entry.names.values()):
                self.assertEqual(resolve_plant_family_key(spelling), entry.botanical_name, spelling)

    def test_case_whitespace_umlaut_and_diacritic_variants_resolve(self):
        cases = {
            'brassicaceae': 'Brassicaceae',
            '  BRASSICACEAE ': 'Brassicaceae',
            'Kreuzbluetler': 'Brassicaceae',
            'kreuzblütler.': 'Brassicaceae',
            'cruciferes': 'Brassicaceae',
            'umbeliferas': 'Apiaceae',
            'ijskruidfamilie': 'Aizoaceae',
            'mittagsblumengewaechse': 'Aizoaceae',
            'polypodiaceae': 'Polypodiaceae',
        }
        for spelling, expected in cases.items():
            self.assertEqual(resolve_plant_family_key(spelling), expected, spelling)

    def test_common_variants_and_historical_synonyms_resolve(self):
        cases = {
            'Kreuzblütengewächse': 'Brassicaceae',
            'Kohlgewächse': 'Brassicaceae',
            'Cruciferae': 'Brassicaceae',
            'Leguminosen': 'Fabaceae',
            'Schmetterlingsblütler': 'Fabaceae',
            'Gänsefußgewächse': 'Chenopodiaceae',
            'Chenopodiaceae': 'Chenopodiaceae',
            'Zwiebelgewächse': 'Amaryllidaceae',
            'Alliaceae': 'Amaryllidaceae',
            'Umbelliferae': 'Apiaceae',
            'Compositae': 'Asteraceae',
            'Valerianaceae': 'Caprifoliaceae',
            'Geißblattgewächse': 'Caprifoliaceae',
            'Tetragoniaceae': 'Aizoaceae',
            'Posteleinfamilie': 'Portulacaceae',
            'Rosengewächse': 'Rosaceae',
        }
        for spelling, family in cases.items():
            self.assertEqual(resolve_plant_family_key(spelling), family, spelling)

    def test_compound_values_resolve_only_when_every_known_part_agrees(self):
        self.assertEqual(resolve_plant_family_key('Kreuzblütler (Brassicaceae)'), 'Brassicaceae')
        self.assertEqual(resolve_plant_family_key('Kohlgewächse / Cruciferae'), 'Brassicaceae')
        self.assertEqual(resolve_plant_family_key('IJskruidfamilie (Aizoaceae)'), 'Aizoaceae')
        self.assertIsNone(resolve_plant_family_key('Nachtschatten / Kürbisgewächse'))
        self.assertIsNone(resolve_plant_family_key('Nachtschatten / Kürbis'))
        self.assertIsNone(resolve_plant_family_key('Kreuzblütler (Kohl, Rettich)'))

    def test_unknown_values_do_not_resolve(self):
        for spelling in ('Fantasiegewächse', 'Notafamilyaceae', 'Kohl', '', None, '   '):
            self.assertIsNone(resolve_plant_family_key(spelling), spelling)


class PlantFamilySeedTest(TestCase):
    def test_migration_seeds_all_vascular_families_and_preserves_legacy_defaults(self):
        families = {
            family.pk: family for family in PlantFamily.objects.prefetch_related('translations')
        }
        self.assertEqual(len(families), len(VASCULAR_PLANT_FAMILY_DATA))
        self.assertTrue(LEGACY_PLANT_FAMILY_NAMES.issubset(families))
        self.assertTrue(COMMON_PLANT_FAMILY_NAMES.issubset(families))
        for key, (german_name, default_break) in EXPECTED_LEGACY_SEED.items():
            family = families[key]
            self.assertEqual(family.localized_name('de'), (german_name, 'de'))
            self.assertEqual(family.localized_name('en')[1], 'en')
            self.assertEqual(family.localized_name('fr')[1], 'fr')
            self.assertEqual(family.localized_name('es')[1], 'es')
            self.assertEqual(family.localized_name('it')[1], 'it')
            self.assertEqual(family.localized_name('nl')[1], 'nl')
            self.assertEqual(family.default_rotation_break_years, default_break)

        # Aizoaceae, Portulacaceae, Rosaceae and fern families are present with unknown break.
        for key in ('Aizoaceae', 'Portulacaceae', 'Rosaceae', 'Polypodiaceae'):
            self.assertIsNone(families[key].default_rotation_break_years)
        self.assertEqual(families['Aizoaceae'].localized_name('nl'), ('IJskruidfamilie', 'nl'))
        self.assertEqual(
            families['Aizoaceae'].localized_name('de'), ('Mittagsblumengewächse', 'de')
        )

    def test_localized_name_uses_scientific_name_without_english_fallback(self):
        # Montiaceae intentionally has no pt vernacular label -> returns scientific name.
        montiaceae = PlantFamily.objects.prefetch_related('translations').get(pk='Montiaceae')
        self.assertEqual(montiaceae.localized_name('pt'), ('Montiaceae', ''))
        # Family without any translations returns scientific name in every locale.
        acanthaceae = PlantFamily.objects.prefetch_related('translations').get(pk='Acanthaceae')
        for code in ('de', 'en', 'fr', 'es', 'it', 'pt', 'nl', 'sv'):
            self.assertEqual(acanthaceae.localized_name(code), ('Acanthaceae', ''))
        # Family with only an English label still displays scientific name in Dutch.
        custom = PlantFamily.objects.create(botanical_name='Testonlyaceae')
        PlantFamilyTranslation.objects.create(
            family=custom, language_code='en', name='English only',
        )
        custom = PlantFamily.objects.prefetch_related('translations').get(pk='Testonlyaceae')
        self.assertEqual(custom.localized_name('en'), ('English only', 'en'))
        self.assertEqual(custom.localized_name('nl'), ('Testonlyaceae', ''))

    def test_sync_is_idempotent_and_preserves_custom_metadata(self):
        brassicaceae = PlantFamily.objects.get(pk='Brassicaceae')
        brassicaceae.default_rotation_break_years = 6
        brassicaceae.save(update_fields=['default_rotation_break_years'])
        PlantFamilyTranslation.objects.filter(
            family_id='Aizoaceae', language_code='nl'
        ).update(name='Aangepaste naam')

        first = sync_vascular_plant_families(PlantFamily, PlantFamilyTranslation)
        second = sync_vascular_plant_families(PlantFamily, PlantFamilyTranslation)
        self.assertFalse(first.has_changes)
        self.assertFalse(second.has_changes)
        self.assertEqual(second.families_created, 0)
        self.assertEqual(second.translations_created, 0)

        brassicaceae.refresh_from_db()
        self.assertEqual(brassicaceae.default_rotation_break_years, 6)
        self.assertEqual(
            PlantFamilyTranslation.objects.get(family_id='Aizoaceae', language_code='nl').name,
            'Aangepaste naam',
        )

    def test_sync_management_command_is_idempotent(self):
        out = StringIO()
        call_command('sync_plant_families', stdout=out)
        self.assertIn('0 families created', out.getvalue())
        self.assertIn('0 translations created', out.getvalue())

    def test_default_breaks_map_every_family(self):
        breaks = load_plant_family_default_breaks()
        self.assertEqual(breaks['Brassicaceae'], 4)
        self.assertIsNone(breaks['Poaceae'])
        self.assertIsNone(breaks['Aizoaceae'])

    def test_coerce_keeps_stored_keys_and_maps_free_text(self):
        PlantFamily.objects.create(botanical_name='Customtestaceae')
        PlantFamilyTranslation.objects.create(
            family_id='Customtestaceae', language_code='nl', name='Testfamilie'
        )
        with self.assertNumQueries(1):
            self.assertEqual(coerce_plant_family_key('Customtestaceae'), 'Customtestaceae')
        with self.assertNumQueries(1):
            self.assertEqual(coerce_plant_family_key('customtestaceae'), 'Customtestaceae')
        with self.assertNumQueries(1):
            self.assertEqual(coerce_plant_family_key('Testfamilie'), 'Customtestaceae')
        with self.assertNumQueries(1):
            self.assertEqual(coerce_plant_family_key('Aizoaceae'), 'Aizoaceae')
        with self.assertNumQueries(1):
            self.assertEqual(coerce_plant_family_key('IJskruidfamilie'), 'Aizoaceae')
        with self.assertNumQueries(1):
            self.assertEqual(coerce_plant_family_key('Kreuzblütler'), 'Brassicaceae')
        with self.assertNumQueries(1):
            self.assertIsNone(coerce_plant_family_key('Fantasiegewächse'))
        self.assertIsNone(coerce_plant_family_key(''))
