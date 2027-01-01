"""The search folding of ``docs/search.md``, on the examples the frontend also runs."""

import json
from pathlib import Path

from django.test import SimpleTestCase

from farm.utils import (
    all_terms_found,
    build_search_text,
    normalize_search_text,
    search_query_terms,
    spelled_out_umlaut_fragments,
)

CASES = json.loads(
    (Path(__file__).resolve().parents[3] / 'tests' / 'fixtures' / 'search_text.json')
    .read_text(encoding='utf-8'),
)


class SearchTextTest(SimpleTestCase):
    def _found(self, text: str, query: str) -> bool:
        return all_terms_found(search_query_terms(query), [build_search_text(text)])

    def test_shared_examples(self) -> None:
        for expected, cases in ((True, CASES['found']), (False, CASES['notFound'])):
            for text, query in cases:
                with self.subTest(text=text, query=query):
                    self.assertIs(self._found(text, query), expected)

    def test_identity_folding_is_unchanged(self) -> None:
        self.assertEqual(normalize_search_text('Möhre'), 'mohre')
        self.assertEqual(build_search_text('Möhre'), 'mohre\nmoehre')
        self.assertEqual(build_search_text('Cœur'), 'coeur')

    def test_stored_text_prefilter_keeps_every_spelled_out_hit(self) -> None:
        for text, query in CASES['found']:
            for term in search_query_terms(query):
                fragments = spelled_out_umlaut_fragments(term)
                if not fragments or term not in build_search_text(text):
                    continue
                with self.subTest(text=text, term=term):
                    self.assertTrue(all(part in normalize_search_text(text) for part in fragments))
