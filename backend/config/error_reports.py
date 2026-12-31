"""Minimal exception report for the generic operator error emails (#3398).

Django's default report carries client IP addresses, cookies, headers, request
data and the settings. This one is built from an explicit list of values, so
nothing else can reach the email. The server error log is not affected.

Loaded while Django configures logging, before the app registry is ready, so
this module must not import models or app code.
"""

from __future__ import annotations

import logging
import traceback
from types import TracebackType
from typing import Any

from django.conf import settings
from django.http import HttpRequest
from django.urls import resolve
from django.utils import timezone
from django.utils.functional import SimpleLazyObject, empty
from django.utils.html import format_html
from django.utils.log import AdminEmailHandler
from django.views.debug import ExceptionReporter

_SECRET_URL_KWARG = 'token'


def _escape(value: str) -> str:
    """Keep a client-controlled value on one line, as Django does for its request log."""
    return value.encode('unicode_escape').decode('ascii')


def _resolved_user_id(request: HttpRequest) -> int | None:
    """Return the signed-in user's ID only if the request already loaded the user.

    Loading it here would query the database, possibly inside the broken
    transaction that is being reported.
    """
    try:
        user = request.__dict__.get('user')
        if isinstance(user, SimpleLazyObject) and user._wrapped is empty:
            user = request.__dict__.get('_cached_user')
        if user is None or not user.is_authenticated:
            return None
        return int(user.pk)
    except Exception:  # noqa: BLE001 - the report must never fail on the user
        return None


def _mask_url_tokens(text: str, request: HttpRequest) -> str:
    """Replace secret path segments, such as an invitation token, in ``text``."""
    try:
        match = request.resolver_match or resolve(request.path_info)
        token = match.kwargs.get(_SECRET_URL_KWARG)
    except Exception:  # noqa: BLE001 - an unresolvable path has no known token
        return text
    return text.replace(_escape(str(token)), f'<{_SECRET_URL_KWARG}>') if token else text


class OperatorExceptionReporter(ExceptionReporter):
    """Report only what is needed to find the error.

    The traceback is Python's plain one: source lines and chained exceptions,
    but no local variables. Exception messages are kept unchanged.
    """

    def _request_line(self) -> str:
        if self.request is None:
            return ''
        path = _mask_url_tokens(_escape(self.request.path), self.request)
        return f'{_escape(self.request.method or "")} {path}'

    def get_subject(self, level: str) -> str:
        """Name the error without its message, which may carry user data."""
        name = self.exc_type.__name__ if self.exc_type else 'Error'
        request_line = self._request_line()
        return f'{level}: {name} at {request_line}' if request_line else f'{level}: {name}'

    def _error_lines(self) -> list[str]:
        if self.exc_type is None:
            # Without an exception Django passes the log message as the value.
            message = str(self.exc_value)
            if self.request is not None:
                message = _mask_url_tokens(message, self.request)
            return [f'Message: {message}']
        summary = ''.join(traceback.format_exception_only(self.exc_type, self.exc_value))
        full = ''.join(traceback.format_exception(self.exc_type, self.exc_value, self.tb))
        return [f'Exception: {summary}', full]

    def get_traceback_text(self) -> str:
        lines = [
            f'Time (UTC): {timezone.now().isoformat()}',
            f'Environment: {settings.DEPLOYMENT_ENVIRONMENT}',
            f'App release: {settings.APP_VERSION}',
        ]
        if self.request is not None:
            lines.append(f'Request: {self._request_line()}')
            user_id = _resolved_user_id(self.request)
            if user_id is not None:
                lines.append(f'User ID: {user_id}')
        text = '\n'.join([*lines, '', *self._error_lines()])
        # A lone surrogate in an exception message must not lose the email.
        return text.encode('utf-8', 'backslashreplace').decode('utf-8')

    def get_traceback_html(self) -> str:
        return format_html('<pre>{}</pre>', self.get_traceback_text())


class OperatorEmailHandler(AdminEmailHandler):
    """``AdminEmailHandler`` whose subject and body come only from the reporter.

    Django's ``emit`` puts the client's IP class and the log message into the
    subject and body, so it is replaced. No HTML part is ever attached.
    """

    def __init__(self, email_backend: str | None = None) -> None:
        super().__init__(
            email_backend=email_backend,
            reporter_class='config.error_reports.OperatorExceptionReporter',
        )

    def emit(self, record: logging.LogRecord) -> None:
        if not settings.ADMINS:
            return
        try:
            request: Any = getattr(record, 'request', None)
            exc_info: tuple[type[BaseException] | None, Any, TracebackType | None]
            if record.exc_info and record.exc_info[0]:
                exc_info = record.exc_info
            else:
                exc_info = (None, record.getMessage(), None)
            reporter = self.reporter_class(
                request if isinstance(request, HttpRequest) else None, *exc_info, is_email=True,
            )
            self.send_mail(
                self.format_subject(reporter.get_subject(record.levelname)),
                reporter.get_traceback_text(),
                fail_silently=True,
            )
        except Exception:  # noqa: BLE001 - a failed email must not break the request
            self.handleError(record)
