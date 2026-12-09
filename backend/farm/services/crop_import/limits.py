"""Bounds shared by both crop import paths (#2378).

One request carries at most ``MAX_IMPORT_ROWS`` rows, and a project runs one
import request at a time. The slot is a cache key: like the rate limits it
lapses when the shared cache is unavailable, because it protects server
capacity, not data. Concurrent writes stay safe through the project row lock
and the import idempotency checks either way.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator, Sized
from contextlib import contextmanager

from django.core.cache import cache
from rest_framework import status
from rest_framework.response import Response

from config.responses import api_error_response

MAX_IMPORT_ROWS = 500
TOO_MANY_ROWS_CODE = 'crop_import_too_many_rows'
IMPORT_IN_PROGRESS_CODE = 'crop_import_in_progress'
RETRY_AFTER_SECONDS = 30
# Upper bound for a slot whose request died without releasing it.
SLOT_TIMEOUT_SECONDS = 10 * 60


class ImportInProgress(Exception):
    """Another import request of the same project is running."""


def too_many_rows_response(rows: Sized) -> Response | None:
    """A 400 telling the client to split the batch, or None when the rows fit."""
    if len(rows) <= MAX_IMPORT_ROWS:
        return None
    return api_error_response(
        code=TOO_MANY_ROWS_CODE,
        detail=(
            f'An import request takes at most {MAX_IMPORT_ROWS} rows; this one has '
            f'{len(rows)}. Split it into batches of up to {MAX_IMPORT_ROWS} rows.'
        ),
        status_code=status.HTTP_400_BAD_REQUEST,
        max_rows=MAX_IMPORT_ROWS,
    )


def import_in_progress_response() -> Response:
    """The 409 for a second concurrent import request, with a retry hint."""
    response = api_error_response(
        code=IMPORT_IN_PROGRESS_CODE,
        detail=(
            'Another import is running in this project. '
            f'Retry in about {RETRY_AFTER_SECONDS} seconds.'
        ),
        status_code=status.HTTP_409_CONFLICT,
        retry_after=RETRY_AFTER_SECONDS,
    )
    response['Retry-After'] = str(RETRY_AFTER_SECONDS)
    return response


def _slot_key(project_id: int) -> str:
    return f'crop-import-running:{project_id}'


@contextmanager
def project_import_slot(project_id: int) -> Iterator[None]:
    """Hold the project's import slot for the duration of one request.

    :raises ImportInProgress: when another request of the project holds it.
    """
    key = _slot_key(project_id)
    token = uuid.uuid4().hex
    # A failed add with no stored holder means the cache is unavailable: let the import run.
    if not cache.add(key, token, SLOT_TIMEOUT_SECONDS) and cache.get(key) is not None:
        raise ImportInProgress
    try:
        yield
    finally:
        if cache.get(key) == token:
            cache.delete(key)
