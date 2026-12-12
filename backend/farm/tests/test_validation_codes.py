from decimal import Decimal

from rest_framework import serializers

from farm.common.validation_codes import _validation_header, coded, field_error_entries


class _Sample(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=5, decimal_places=2, max_value=Decimal('100'))
    day = serializers.DateField()


def _entries(data: dict) -> dict:
    serializer = _Sample(data=data)
    assert not serializer.is_valid()
    return field_error_entries(serializer.errors, serializer, {})


def test_builtin_messages_become_codes_with_their_limit():
    assert _entries({'amount': '120', 'day': 'soon'}) == {
        'amount': [{'code': 'max_value', 'limit': '100'}],
        'day': [{'code': 'invalid'}],
    }


def test_uncoded_prose_stays_text_so_the_browser_reports_it():
    detail = serializers.ValidationError({'amount': ['Something new went wrong.']}).detail

    assert field_error_entries(detail, _Sample(), {}) == {'amount': ['Something new went wrong.']}


def test_coded_messages_carry_their_params():
    detail = serializers.ValidationError({'day': [coded('Outside.', 'outside')]}).detail

    assert field_error_entries(detail, _Sample(), {'outside': {'start': '2026-01-01'}}) == {
        'day': [{'code': 'outside', 'start': '2026-01-01'}],
    }


def test_header_omits_free_text_unknown_rules_nested_and_ambiguous_sources() -> None:
    detail = serializers.ValidationError({
        'private-918273': [coded('private', 'required')],
        'variety': [coded('private', 'unregistered_rule')],
        'name': ['A custom message without a stable code.'],
        'notes': [coded('private', 'required'), coded('private', 'max_length')],
        'layout': {'name': [coded('private', 'required')]},
        'crop': [coded('private', 'does_not_exist')],
    }).detail

    assert _validation_header('plan_update', detail, None) == 'plan_update crop:does_not_exist'


def test_header_never_carries_more_than_eight_pairs() -> None:
    fields = ['crop', 'bed', 'site', 'season', 'row_count', 'notes', 'layout', 'parcel', 'name']
    detail = {name: [coded('private', 'required')] for name in fields}

    header = _validation_header('plan_update', detail, None)
    assert header.split() == ['plan_update', *(f'{name}:required' for name in fields[:8])]
