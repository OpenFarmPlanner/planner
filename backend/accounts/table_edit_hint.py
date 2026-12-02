"""Per-user state of the contextual "how to edit a table cell" hint.

The hint is shared by every inline-editing table, so one flag and one counter
cover all of them, on every device of the user.
"""
from __future__ import annotations

from typing import Literal, TypedDict

from django.contrib.auth.models import AbstractBaseUser
from django.db import transaction

from .models import UserProjectSettings

TABLE_EDIT_HINT_MAX_SHOWN = 3

TableEditHintEvent = Literal['shown', 'edited', 'dismissed']
TABLE_EDIT_HINT_EVENTS: tuple[TableEditHintEvent, ...] = ('shown', 'edited', 'dismissed')


class TableEditHintState(TypedDict):
    done: bool
    shown_count: int


def serialize_table_edit_hint(settings_row: UserProjectSettings | None) -> TableEditHintState:
    """Return the hint state for the API; a user without settings has never seen it."""
    if settings_row is None:
        return {'done': False, 'shown_count': 0}
    return {
        'done': settings_row.table_edit_hint_done,
        'shown_count': settings_row.table_edit_hint_shown_count,
    }


def record_table_edit_hint_event(
    user: AbstractBaseUser,
    event: TableEditHintEvent,
) -> TableEditHintState:
    """Apply one hint event and return the new state.

    ``shown`` counts a display and retires the hint after the last allowed
    one; ``edited`` (the user started an edit the spreadsheet way) and
    ``dismissed`` (the close button) retire it at once. The row is locked so
    two tabs reporting at the same time cannot lose a count.
    """
    with transaction.atomic():
        settings_row, _created = (
            UserProjectSettings.objects.select_for_update().get_or_create(user=user)
        )
        # A pre-reset client cannot supply the generation of the reset state.
        if settings_row.hint_generation == 0:
            apply_table_edit_hint_event(settings_row, event)
    return serialize_table_edit_hint(settings_row)


def apply_table_edit_hint_event(row, event, *, display_id=None):
    """Apply a display or retirement while holding the account settings lock."""
    if row.table_edit_hint_done:
        return
    fields = ['table_edit_hint_done', 'updated_at']
    if event == 'shown':
        if display_id is not None:
            receipt = str(display_id)
            if receipt in row.table_edit_hint_display_ids:
                return
            row.table_edit_hint_display_ids = [*row.table_edit_hint_display_ids, receipt]
            fields.append('table_edit_hint_display_ids')
        row.table_edit_hint_shown_count = min(
            row.table_edit_hint_shown_count + 1, TABLE_EDIT_HINT_MAX_SHOWN,
        )
        fields.append('table_edit_hint_shown_count')
        row.table_edit_hint_done = row.table_edit_hint_shown_count >= TABLE_EDIT_HINT_MAX_SHOWN
    else:
        row.table_edit_hint_done = True
    row.save(update_fields=fields)
