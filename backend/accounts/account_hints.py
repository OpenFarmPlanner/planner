"""One-time discovery tips stored and reset for the authenticated account."""

from django.db import transaction
from rest_framework import serializers
from rest_framework.exceptions import APIException, PermissionDenied

from .models import UserProjectSettings
from .table_edit_hint import apply_table_edit_hint_event, serialize_table_edit_hint

DISMISSIBLE_HINTS = (
    'table-context-menu-mouse',
    'table-context-menu-touch',
    'graphic-context-menu-mouse',
    'graphic-context-menu-touch',
    'graphic-optional-planning',
    'graphic-plant-placement',
    'shortcut-discovery',
)
TABLE_EDIT = 'table-edit'
TASK_DRAG = 'task-drag'
HINTS = (*DISMISSIBLE_HINTS, TABLE_EDIT, TASK_DRAG)


class AccountHintResetConflict(APIException):
    status_code = 409
    default_detail = {
        'code': 'hint_reset_stale',
        'detail': 'The account hints changed before this reset.',
    }


class AccountHintScopeSerializer(serializers.Serializer):
    account = serializers.IntegerField(min_value=1)
    generation = serializers.IntegerField(min_value=0)


class AccountHintEventSerializer(AccountHintScopeSerializer):
    event = serializers.ChoiceField(choices=('shown', 'used', 'dismissed', 'reset'))
    hint = serializers.ChoiceField(choices=HINTS, required=False)
    display_id = serializers.UUIDField(required=False)

    def validate(self, attrs):
        event, hint = attrs['event'], attrs.get('hint')
        if (event == 'reset') != (hint is None):
            raise serializers.ValidationError({'hint': 'Choose a hint for this event.'})
        if event == 'shown' and (hint != TABLE_EDIT or 'display_id' not in attrs):
            raise serializers.ValidationError({'display_id': 'Identify the table hint display.'})
        if event != 'shown' and 'display_id' in attrs:
            raise serializers.ValidationError({'display_id': 'Use an ID only for a hint display.'})
        return attrs


def serialize_account_hints(row):
    return {
        'generation': row.hint_generation if row else 0,
        'retired': [hint for hint in DISMISSIBLE_HINTS if row and hint in row.retired_hints],
        'table_edit': serialize_table_edit_hint(row),
        'task_drag_done': row.task_drag_hint_done if row else False,
    }


def require_hint_account(user, data):
    if user.pk != data['account']:
        raise PermissionDenied('This hint request belongs to a different account.')


def locked_hint_settings(user):
    return UserProjectSettings.objects.select_for_update().get_or_create(user=user)[0]


def _reset(row):
    row.hint_generation += 1
    row.retired_hints = []
    row.task_drag_hint_done = False
    row.table_edit_hint_done = False
    row.table_edit_hint_shown_count = 0
    row.table_edit_hint_display_ids = []
    row.save(update_fields=[
        'hint_generation', 'retired_hints', 'task_drag_hint_done',
        'table_edit_hint_done', 'table_edit_hint_shown_count',
        'table_edit_hint_display_ids', 'updated_at',
    ])


@transaction.atomic
def record_account_hint_event(user, data):
    require_hint_account(user, data)
    row = locked_hint_settings(user)
    event, hint = data['event'], data.get('hint')
    # Delayed events receive the new state. A reset needs a distinct response
    # so the client reports success only when its explicit reset was applied.
    if row.hint_generation != data['generation']:
        if event == 'reset':
            raise AccountHintResetConflict()
        return serialize_account_hints(row)
    if event == 'reset':
        _reset(row)
    elif hint == TABLE_EDIT:
        apply_table_edit_hint_event(row, event, display_id=data.get('display_id'))
    elif hint == TASK_DRAG:
        if not row.task_drag_hint_done:
            row.task_drag_hint_done = True
            row.save(update_fields=['task_drag_hint_done', 'updated_at'])
    elif hint not in row.retired_hints:
        row.retired_hints = [*row.retired_hints, hint]
        row.save(update_fields=['retired_hints', 'updated_at'])
    return serialize_account_hints(row)
