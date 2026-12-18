"""Opt-in compact mode shared by the list endpoints that serve large records (#2747)."""

from __future__ import annotations

from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter
from rest_framework.request import Request

COMPACT_QUERY_PARAM = 'compact'
_TRUE_VALUES = frozenset({'1', 'true', 'True'})

COMPACT_PARAMETER = OpenApiParameter(
    COMPACT_QUERY_PARAM,
    OpenApiTypes.BOOL,
    description=(
        'Return compact records: the fields needed to identify, filter and choose an entry, '
        'without long texts and nested lists (`1` or `true`). Retrieve one entry for its '
        'full record. The default list response is unchanged.'
    ),
)


def is_compact_list_request(request: Request, action: str | None) -> bool:
    """Whether ``request`` asks a list action for compact records."""
    return action == 'list' and request.query_params.get(COMPACT_QUERY_PARAM) in _TRUE_VALUES
