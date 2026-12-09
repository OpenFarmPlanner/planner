from decimal import Decimal

from rest_framework import serializers

from farm.common.validation_codes import coded, field_error_entries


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
