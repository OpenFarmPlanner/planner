"""Shared finite vocabulary for rejected crop, planting-plan and growing-area writes."""

import json
from pathlib import Path

_registry = json.loads(Path(__file__).with_suffix('.json').read_text(encoding='utf-8'))
SAVE_ROUTES: dict[str, str] = _registry['actions']
SAVE_FIELDS: frozenset[str] = frozenset(_registry['fields'])
SAVE_RULES: frozenset[str] = frozenset(_registry['rules'])
# Uncoded legacy messages and tokens mapped to frontend i18n keys (shared with errors.ts).
LOCALIZED_MESSAGES: frozenset[str] = frozenset(_registry['localized_messages'])
