"""Advisory name hints for new library varieties (#2421)."""

from __future__ import annotations

from django.test import TestCase

from crops.models import CropSpecies, CropSpeciesTranslation
from farm.models import PublicCrop, PublicCropTradeName
from farm.services.public_crop_name_suggestions import (
    NAME_SUGGESTION_LIMIT,
    SUGGESTION_COMPOSITE_NAME,
    SUGGESTION_SIMILAR_SPELLING,
    SUGGESTION_SPELLING_VARIANT,
    TYPE_NAME_SOURCE_NAME,
    TYPE_NAME_SOURCE_SYNONYM,
    TYPE_NAME_SOURCE_TRANSLATION,
    classify_name_pair,
    find_name_suggestions,
    find_type_name_match,
)


class ClassifyNamePairTests(TestCase):
    def test_hint_kinds(self) -> None:
        cases = [
            ('Nantaise 2', 'Nantaise 2/Milan', SUGGESTION_COMPOSITE_NAME),
            ('Nantaise 2/Milan', 'Nantaise 2', SUGGESTION_COMPOSITE_NAME),
            ('Milan', 'Nantaise 2 (Milan)', SUGGESTION_COMPOSITE_NAME),
            ('Black-Krim', 'Black Krim', SUGGESTION_SPELLING_VARIANT),
            ('Coeur de boeuf', 'Cœur de bœuf', SUGGESTION_SPELLING_VARIANT),
            ('Nantaise2', 'Nantaise 2', SUGGESTION_SPELLING_VARIANT),
            ('Moneymaker', 'Moneymaker', SUGGESTION_SPELLING_VARIANT),
            ('Ochsenherz', 'Ochsenhertz', SUGGESTION_SIMILAR_SPELLING),
            ('Gardeners Delight', 'Gardener Delight', SUGGESTION_SIMILAR_SPELLING),
        ]
        for name, other, expected in cases:
            with self.subTest(name=name, other=other):
                self.assertEqual(classify_name_pair(name, other), expected)

    def test_distinct_cultivars_are_not_hinted(self) -> None:
        cases = [
            ('Sungold F1', 'Sungold F2'),
            ('Sungold F1', 'Sungold'),
            ('Nantaise 2', 'Nantaise 3'),
            ('Nantaise 2/Milan', 'Nantaise 3'),
            ('Roma', 'Rome'),
            ('Moneymaker', 'Gardeners Delight'),
            ('Roma', 'Nantaise 2/Milan'),
        ]
        for name, other in cases:
            with self.subTest(name=name, other=other):
                self.assertIsNone(classify_name_pair(name, other))


class FindNameSuggestionsTests(TestCase):
    def setUp(self) -> None:
        self.species = CropSpecies.objects.create(
            name='Möhre', name_normalized='mohre', status=CropSpecies.STATUS_PUBLISHED,
        )
        self.other_species = CropSpecies.objects.create(
            name='Rote Bete', name_normalized='rote-bete', status=CropSpecies.STATUS_PUBLISHED,
        )

    def _entry(
        self, variety: str, *, species: CropSpecies | None = None, **values: object,
    ) -> PublicCrop:
        species = species or self.species
        return PublicCrop.objects.create(
            name=species.name, variety=variety, crop_species=species,
            status=values.pop('status', PublicCrop.STATUS_PUBLISHED), **values,
        )

    def test_composite_name_is_suggested_without_equating(self) -> None:
        entry = self._entry('Nantaise 2/Milan')
        suggestions = find_name_suggestions(crop_species=self.species, variety='Nantaise 2')
        self.assertEqual([item.id for item in suggestions], [entry.id])
        self.assertEqual(suggestions[0].kind, SUGGESTION_COMPOSITE_NAME)
        self.assertEqual(suggestions[0].variety, 'Nantaise 2/Milan')

    def test_other_species_and_unpublished_entries_are_never_suggested(self) -> None:
        self._entry('Nantaise 2/Milan', species=self.other_species)
        self._entry('Nantaise 2/Milan', status=PublicCrop.STATUS_DRAFT)
        self.assertEqual(
            find_name_suggestions(crop_species=self.species, variety='Nantaise 2'), [],
        )

    def test_f1_and_f2_stay_distinguishable(self) -> None:
        self._entry('Sungold F1')
        self.assertEqual(
            find_name_suggestions(crop_species=self.species, variety='Sungold F2'), [],
        )

    def test_exact_identity_matches_are_left_to_the_blocking_check(self) -> None:
        exact = self._entry('Nantaise 2')
        traded = self._entry('Parisian Market')
        PublicCropTradeName.objects.create(
            public_crop=traded, language_code='fr', name='Cœur de bœuf',
        )
        self.assertEqual(
            find_name_suggestions(crop_species=self.species, variety='nantaise  2'), [],
        )
        self.assertNotIn(
            exact.id,
            [item.id for item in find_name_suggestions(
                crop_species=self.species, variety='Nantaise 2',
            )],
        )
        self.assertEqual(
            find_name_suggestions(crop_species=self.species, variety='Coeur de boeuf'), [],
        )

    def test_trade_names_are_compared_with_their_language(self) -> None:
        traded = self._entry('Gelbe Rübe')
        PublicCropTradeName.objects.create(
            public_crop=traded, language_code='fr', name='Carotte jaune/Doree',
        )
        suggestions = find_name_suggestions(crop_species=self.species, variety='Carotte jaune')
        self.assertEqual(len(suggestions), 1)
        self.assertEqual(suggestions[0].kind, SUGGESTION_COMPOSITE_NAME)
        self.assertEqual(
            suggestions[0].matched_trade_name,
            {'language_code': 'fr', 'name': 'Carotte jaune/Doree'},
        )

    def test_excluded_ids_and_species_level_entries_are_skipped(self) -> None:
        own = self._entry('Nantaise 2/Milan')
        self._entry('')
        self.assertEqual(
            find_name_suggestions(
                crop_species=self.species, variety='Nantaise 2', exclude_ids=[own.id],
            ),
            [],
        )

    def test_results_are_bounded_and_ranked_by_closeness(self) -> None:
        for index in range(NAME_SUGGESTION_LIMIT + 3):
            self._entry(f'Nantaise 2/Sorte{index}')
        variant = self._entry('Nantaise-2')
        suggestions = find_name_suggestions(crop_species=self.species, variety='Nantaise 2')
        self.assertEqual(len(suggestions), NAME_SUGGESTION_LIMIT)
        self.assertEqual(suggestions[0].id, variant.id)
        self.assertEqual(suggestions[0].kind, SUGGESTION_SPELLING_VARIANT)

    def test_query_count_does_not_grow_with_the_number_of_entries(self) -> None:
        self._entry('Nantaise 2/Milan')
        with self.assertNumQueries(3):
            find_name_suggestions(crop_species=self.species, variety='Nantaise 2')
        for index in range(10):
            traded = self._entry(f'Sorte {index}')
            PublicCropTradeName.objects.create(
                public_crop=traded, language_code='fr', name=f'Nom {index}',
            )
        with self.assertNumQueries(3):
            find_name_suggestions(crop_species=self.species, variety='Nantaise 2')


class TypeNameMatchTests(TestCase):
    def setUp(self) -> None:
        self.species = CropSpecies.objects.create(
            name='Testwurz', name_normalized='testwurz', status=CropSpecies.STATUS_PUBLISHED,
        )
        CropSpeciesTranslation.objects.create(
            species=self.species, language_code='en', common_name='Testroot',
            synonyms=['Witloof'],
        )

    def test_matches_canonical_name_translation_and_synonym(self) -> None:
        cases = [
            ('Test-Wurz', TYPE_NAME_SOURCE_NAME),
            ('testroot', TYPE_NAME_SOURCE_TRANSLATION),
            ('Wit-Loof', TYPE_NAME_SOURCE_SYNONYM),
        ]
        for variety, source in cases:
            with self.subTest(variety=variety):
                match = find_type_name_match(crop_species=self.species, variety=variety)
                self.assertIsNotNone(match)
                assert match is not None
                self.assertEqual(match.source, source)

    def test_unrelated_and_other_species_names_do_not_match(self) -> None:
        self.assertIsNone(find_type_name_match(crop_species=self.species, variety='Zuckerhut'))
        self.assertIsNone(find_type_name_match(crop_species=self.species, variety='Tomate'))
        self.assertIsNone(find_type_name_match(crop_species=None, variety='Testwurz'))
