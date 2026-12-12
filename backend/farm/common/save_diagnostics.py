"""Shared finite vocabulary for rejected crop and planting-plan writes."""

import json
from pathlib import Path

_registry = json.loads(Path(__file__).with_suffix('.json').read_text(encoding='utf-8'))
SAVE_ROUTES: dict[str, str] = _registry['actions']
SAVE_FIELDS: frozenset[str] = frozenset(_registry['fields'])
SAVE_RULES: frozenset[str] = frozenset(_registry['rules'])
