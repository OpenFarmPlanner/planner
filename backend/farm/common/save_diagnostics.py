"""Shared finite vocabulary for rejected crop, planting-plan and growing-area writes."""

import json
from pathlib import Path

_registry = json.loads(Path(__file__).with_suffix('.json').read_text(encoding='utf-8'))
SAVE_ROUTES: dict[str, str] = _registry['actions']
SAVE_FIELDS: frozenset[str] = frozenset(_registry['fields'])
SAVE_RULES: frozenset[str] = frozenset(_registry['rules'])
# Uncoded legacy messages the browser still localizes by their normalized text.
LOCALIZED_MESSAGES: frozenset[str] = frozenset(_registry['localized_messages'])
