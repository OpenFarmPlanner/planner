"""Timing windows of a crop (Anzucht, Direktsaat, Pflanzung, Ernte).

Harvest windows are general references for non-perennial crops. A plan's own
harvest dates come from its explicit dates or its planting date and durations.

A window is stored in the unit it was entered in, never as a converted date:

- ``decade``: a start and an end month (1-12), each with a third of the month
  (``early`` = day 1-10, ``mid`` = day 11-20, ``late`` = day 21 to the last day).
- ``iso_week``: a start and an end ISO calendar week, 1-52. Week 53 is never
  accepted; a window across the year end covers it anyway.

A window turns into real dates only for a concrete year, here: the month end
and leap years come from the real calendar, ISO weeks run from the Monday of
the start week to the Sunday of the end week. A window whose start lies after
its end wraps the year end; for a date in year ``Y`` both candidates count,
start in ``Y-1`` to end in ``Y`` and start in ``Y`` to end in ``Y+1``.

A window may be limited to one final growing environment (the parcel values
of #1075: open field, polytunnel, greenhouse); without one it is general.
:func:`applicable_windows` is the one rule for which windows apply in an
environment: per kind the environment's own windows, otherwise the general
ones; an unknown environment uses only the general windows.

A crop's growing methods (#2912) have windows of their own (rows with
``method`` set, never part of the crop's windows). :func:`method_timing_windows`
is the rule for a plan with a method: per kind the method's windows, otherwise
the crop's; applicability follows.

Every rule lives here, so the import, the planning hints and the sowing-month
filter resolve windows identically. The frontend keeps a small equivalent
(``frontend/src/crops/timingWindows.ts``); the shared cases in
``tests/fixtures/timing_windows.json`` keep both sides consistent.
Details: ``docs/timing-windows.md``.
"""

from __future__ import annotations

import calendar
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from farm.models import Crop, CropGrowingMethod, CropTimingWindow

KIND_PRE_CULTIVATION = 'pre_cultivation'
KIND_DIRECT_SOWING = 'direct_sowing'
KIND_PLANTING = 'planting'
KIND_HARVEST = 'harvest'
# Display, form and export order.
TIMING_WINDOW_KINDS: tuple[str, ...] = (
    KIND_PRE_CULTIVATION,
    KIND_DIRECT_SOWING,
    KIND_PLANTING,
    KIND_HARVEST,
)
# The kinds the "sowing possible in month" filter reads.
SOWING_KINDS: tuple[str, ...] = (KIND_PRE_CULTIVATION, KIND_DIRECT_SOWING)

UNIT_DECADE = 'decade'
UNIT_ISO_WEEK = 'iso_week'
TIMING_WINDOW_UNITS: tuple[str, ...] = (UNIT_DECADE, UNIT_ISO_WEEK)

DECADE_EARLY = 'early'
DECADE_MID = 'mid'
DECADE_LATE = 'late'
DECADES: tuple[str, ...] = (DECADE_EARLY, DECADE_MID, DECADE_LATE)
# Stored as 1-3 so a database constraint can range-check it.
DECADE_NUMBERS: dict[str, int] = {DECADE_EARLY: 1, DECADE_MID: 2, DECADE_LATE: 3}
DECADE_BY_NUMBER: dict[int, str] = {number: decade for decade, number in DECADE_NUMBERS.items()}
_DECADE_FIRST_DAY: dict[str, int] = {DECADE_EARLY: 1, DECADE_MID: 11, DECADE_LATE: 21}

MAX_ISO_WEEK = 52

# The final growing environments a window can be limited to; the same values
# as a parcel's cultivation environment (#1075). ``None`` is general.
ENVIRONMENT_OPEN_FIELD = 'open_field'
ENVIRONMENT_POLYTUNNEL = 'polytunnel'
ENVIRONMENT_GREENHOUSE = 'greenhouse'
TIMING_WINDOW_ENVIRONMENTS: tuple[str, ...] = (
    ENVIRONMENT_OPEN_FIELD,
    ENVIRONMENT_POLYTUNNEL,
    ENVIRONMENT_GREENHOUSE,
)


@dataclass(frozen=True)
class TimingWindow:
    """One window of one kind, in exactly one unit.

    Decade windows set the four month/decade fields, week windows the two week
    fields; the other unit's fields stay ``None``. ``environment`` is one of
    :data:`TIMING_WINDOW_ENVIRONMENTS`, or ``None`` for a general window.
    """

    kind: str
    unit: str
    start_month: int | None = None
    start_decade: str | None = None
    end_month: int | None = None
    end_decade: str | None = None
    start_week: int | None = None
    end_week: int | None = None
    environment: str | None = None

    @classmethod
    def decade(
        cls, kind: str, start_month: int, start_decade: str, end_month: int, end_decade: str,
        environment: str | None = None,
    ) -> TimingWindow:
        return cls(
            kind=kind, unit=UNIT_DECADE,
            start_month=start_month, start_decade=start_decade,
            end_month=end_month, end_decade=end_decade,
            environment=environment,
        )

    @classmethod
    def weeks(
        cls, kind: str, start_week: int, end_week: int, environment: str | None = None,
    ) -> TimingWindow:
        return cls(
            kind=kind, unit=UNIT_ISO_WEEK, start_week=start_week, end_week=end_week,
            environment=environment,
        )

    @classmethod
    def from_model(cls, row: CropTimingWindow) -> TimingWindow:
        return cls(
            kind=row.kind,
            unit=row.unit,
            start_month=row.start_month,
            start_decade=DECADE_BY_NUMBER.get(row.start_decade) if row.start_decade else None,
            end_month=row.end_month,
            end_decade=DECADE_BY_NUMBER.get(row.end_decade) if row.end_decade else None,
            start_week=row.start_week,
            end_week=row.end_week,
            environment=row.environment or None,
        )

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> TimingWindow:
        """From the API/snapshot shape (see :meth:`as_dict`); no validation.

        A dict without ``environment`` (snapshots, exports and API writes from
        before #2361) is a general window.
        """
        return cls(
            kind=data['kind'],
            unit=data['unit'],
            start_month=data.get('start_month'),
            start_decade=data.get('start_decade'),
            end_month=data.get('end_month'),
            end_decade=data.get('end_decade'),
            start_week=data.get('start_week'),
            end_week=data.get('end_week'),
            environment=data.get('environment') or None,
        )

    def as_dict(self) -> dict[str, Any]:
        """The API shape: every field, unused ones ``None``."""
        return {
            'kind': self.kind,
            'unit': self.unit,
            'start_month': self.start_month,
            'start_decade': self.start_decade,
            'end_month': self.end_month,
            'end_decade': self.end_decade,
            'start_week': self.start_week,
            'end_week': self.end_week,
            'environment': self.environment,
        }

    def snapshot_dict(self) -> dict[str, Any]:
        """The history-snapshot shape: :meth:`as_dict`, with ``environment`` only when set.

        A general window keeps the shape it had before environments existed, so
        older revisions and project snapshots compare equal to unchanged windows.
        """
        data = self.as_dict()
        if self.environment is None:
            del data['environment']
        return data

    def model_kwargs(self) -> dict[str, Any]:
        """Keyword arguments for a ``CropTimingWindow`` row (decades as 1-3)."""
        return {
            'kind': self.kind,
            'unit': self.unit,
            'start_month': self.start_month,
            'start_decade': DECADE_NUMBERS.get(self.start_decade or ''),
            'end_month': self.end_month,
            'end_decade': DECADE_NUMBERS.get(self.end_decade or ''),
            'start_week': self.start_week,
            'end_week': self.end_week,
            'environment': self.environment,
        }

    @property
    def wraps_year_end(self) -> bool:
        """Whether the start lies after the end, i.e. the window spans New Year."""
        if self.unit == UNIT_ISO_WEEK:
            return (self.start_week or 0) > (self.end_week or 0)
        start = ((self.start_month or 0), DECADE_NUMBERS.get(self.start_decade or '', 0))
        end = ((self.end_month or 0), DECADE_NUMBERS.get(self.end_decade or '', 0))
        return start > end


def validate_timing_window(window: TimingWindow) -> str | None:
    """A machine code for what makes the window invalid, or ``None`` when it is valid.

    Mirrors the ``CropTimingWindow`` database constraints, so the API can
    reject a window with a readable error before the database would.
    """
    if window.kind not in TIMING_WINDOW_KINDS:
        return 'invalid_kind'
    if window.environment is not None and window.environment not in TIMING_WINDOW_ENVIRONMENTS:
        return 'invalid_environment'
    if window.unit == UNIT_DECADE:
        return _validate_decade_window(window)
    if window.unit == UNIT_ISO_WEEK:
        return _validate_week_window(window)
    return 'invalid_unit'


def _validate_decade_window(window: TimingWindow) -> str | None:
    if None in (window.start_month, window.start_decade, window.end_month, window.end_decade):
        return 'incomplete'
    if not all(1 <= month <= 12 for month in (window.start_month, window.end_month)):
        return 'invalid_month'
    if window.start_decade not in DECADES or window.end_decade not in DECADES:
        return 'invalid_decade'
    if window.start_week is not None or window.end_week is not None:
        return 'mixed_units'
    return None


def _validate_week_window(window: TimingWindow) -> str | None:
    if window.start_week is None or window.end_week is None:
        return 'incomplete'
    if not all(1 <= week <= MAX_ISO_WEEK for week in (window.start_week, window.end_week)):
        return 'invalid_week'
    decade_fields = (window.start_month, window.start_decade, window.end_month, window.end_decade)
    if any(value is not None for value in decade_fields):
        return 'mixed_units'
    return None


# --------------------------------------------------------------------------
# Resolution to real dates
# --------------------------------------------------------------------------

def _decade_start(year: int, month: int, decade: str) -> date:
    return date(year, month, _DECADE_FIRST_DAY[decade])


def _decade_end(year: int, month: int, decade: str) -> date:
    if decade == DECADE_EARLY:
        return date(year, month, 10)
    if decade == DECADE_MID:
        return date(year, month, 20)
    return date(year, month, calendar.monthrange(year, month)[1])


def _start_in(window: TimingWindow, year: int) -> date:
    if window.unit == UNIT_ISO_WEEK:
        return date.fromisocalendar(year, window.start_week, 1)
    return _decade_start(year, window.start_month, window.start_decade)


def _end_in(window: TimingWindow, year: int) -> date:
    if window.unit == UNIT_ISO_WEEK:
        return date.fromisocalendar(year, window.end_week, 7)
    return _decade_end(year, window.end_month, window.end_decade)


def resolve_window(window: TimingWindow, year: int) -> list[tuple[date, date]]:
    """The date ranges (inclusive) the window stands for when checking a date in ``year``.

    One range for an ordinary window; two for one across the year end (start in
    ``year - 1`` to end in ``year``, and start in ``year`` to end in ``year + 1``).
    """
    year_pairs = [(year, year)]
    if window.wraps_year_end:
        year_pairs = [(year - 1, year), (year, year + 1)]
    return [
        (_start_in(window, start_year), _end_in(window, end_year))
        for start_year, end_year in year_pairs
        # A date near year 1 or 9999 has no neighbouring year to resolve in.
        if date.min.year <= start_year and end_year <= date.max.year
    ]


def window_contains(window: TimingWindow, day: date) -> bool:
    """Whether ``day`` lies in the window, resolved in ``day``'s year.

    A week window is also resolved in ``day``'s ISO year, which differs from the
    calendar year for the first and last days of a year (31 Dec 2025 is in
    week 1 of 2026).
    """
    years = {day.year}
    if window.unit == UNIT_ISO_WEEK:
        years.add(day.isocalendar()[0])
    return any(
        start <= day <= end
        for year in years
        for start, end in resolve_window(window, year)
    )


def any_window_contains(windows: Iterable[TimingWindow], day: date) -> bool:
    return any(window_contains(window, day) for window in windows)


def window_overlaps_month(window: TimingWindow, year: int, month: int) -> bool:
    """Whether the window, resolved in ``year``, shares a day with ``month`` of ``year``."""
    month_start = date(year, month, 1)
    month_end = date(year, month, calendar.monthrange(year, month)[1])
    return any(
        start <= month_end and end >= month_start
        for start, end in resolve_window(window, year)
    )


def _months_overlapped(start: date, end: date, year: int) -> range:
    """The months of ``year`` that share a day with the inclusive range ``start``-``end``."""
    if start.year > year or end.year < year:
        return range(0)
    first = start.month if start.year == year else 1
    last = end.month if end.year == year else 12
    return range(first, last + 1)


@lru_cache(maxsize=4096)
def _window_months(window: TimingWindow, year: int) -> frozenset[int]:
    """The months of ``year`` one window overlaps; a pure function of both, so cached."""
    months: set[int] = set()
    for start, end in resolve_window(window, year):
        months.update(_months_overlapped(start, end, year))
    return frozenset(months)


def months_covered(windows: Iterable[TimingWindow], year: int) -> list[int]:
    """The months (1-12) of ``year`` any of the windows overlaps, ascending.

    The same months :func:`window_overlaps_month` finds, but each window is
    resolved once instead of once per month, and a window seen before is not
    resolved again: the crop list asks this for every crop and environment (#3012).
    """
    covered: set[int] = set()
    for window in windows:
        covered |= _window_months(window, year)
    return sorted(covered)


# --------------------------------------------------------------------------
# Canonical text (display and export)
# --------------------------------------------------------------------------

# Kept identical to the frontend's i18n resources (`common:months` and
# `crops:timingWindows`); tests/fixtures/timing_windows.json pins both.
_MONTH_NAMES: dict[str, tuple[str, ...]] = {
    'de': (
        'Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
        'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
    ),
    'en': (
        'January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December',
    ),
    'fr': (
        'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
        'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
    ),
    'it': (
        'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
        'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre',
    ),
    'nl': (
        'januari', 'februari', 'maart', 'april', 'mei', 'juni',
        'juli', 'augustus', 'september', 'oktober', 'november', 'december',
    ),
    'sv': (
        'januari', 'februari', 'mars', 'april', 'maj', 'juni',
        'juli', 'augusti', 'september', 'oktober', 'november', 'december',
    ),
    'pt': (
        'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
        'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
    ),
    'es': (
        'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
        'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
    ),
}


@dataclass(frozen=True)
class _TextForms:
    decade_month: Mapping[str, str]
    range: str
    week: str
    week_range: str


_TEXT_FORMS: dict[str, _TextForms] = {
    'de': _TextForms(
        decade_month={
            DECADE_EARLY: 'Anfang {month}',
            DECADE_MID: 'Mitte {month}',
            DECADE_LATE: 'Ende {month}',
        },
        range='{start} bis {end}',
        week='KW {week}',
        week_range='KW {start} bis {end}',
    ),
    'en': _TextForms(
        decade_month={
            DECADE_EARLY: 'early {month}', DECADE_MID: 'mid {month}', DECADE_LATE: 'late {month}',
        },
        range='{start} to {end}',
        week='week {week}',
        week_range='week {start} to {end}',
    ),
    'fr': _TextForms(
        decade_month={
            DECADE_EARLY: 'début {month}', DECADE_MID: 'mi-{month}', DECADE_LATE: 'fin {month}',
        },
        range='{start} à {end}',
        week='semaine {week}',
        week_range='semaines {start} à {end}',
    ),
    'it': _TextForms(
        decade_month={
            DECADE_EARLY: 'inizio {month}', DECADE_MID: 'metà {month}', DECADE_LATE: 'fine {month}',
        },
        range='{start} a {end}',
        week='settimana {week}',
        week_range='settimana {start} a {end}',
    ),
    'nl': _TextForms(
        decade_month={
            DECADE_EARLY: 'begin {month}', DECADE_MID: 'midden {month}',
            DECADE_LATE: 'eind {month}',
        },
        range='{start} tot {end}',
        week='week {week}',
        week_range='week {start} tot {end}',
    ),
    'sv': _TextForms(
        decade_month={
            DECADE_EARLY: 'början av {month}', DECADE_MID: 'mitten av {month}',
            DECADE_LATE: 'slutet av {month}',
        },
        range='{start} till {end}',
        week='vecka {week}',
        week_range='vecka {start} till {end}',
    ),
    'pt': _TextForms(
        decade_month={
            DECADE_EARLY: 'início de {month}', DECADE_MID: 'meados de {month}',
            DECADE_LATE: 'fim de {month}',
        },
        range='de {start} a {end}',
        week='semana {week}',
        week_range='semana {start} a {end}',
    ),
    'es': _TextForms(
        decade_month={
            DECADE_EARLY: 'principios de {month}',
            DECADE_MID: 'mediados de {month}',
            DECADE_LATE: 'finales de {month}',
        },
        range='{start} a {end}',
        week='semana {week}',
        week_range='semanas {start} a {end}',
    ),
}

WINDOW_LIST_SEPARATOR = '; '
DEFAULT_TEXT_LANGUAGE = 'de'
# "<environment>: <window>" in the canonical text of a window limited to one
# growing environment; a general window has no prefix.
# French puts a narrow no-break space before the colon (docs/i18n-glossary.md),
# as the frontend's `text.withEnvironment` does.
ENVIRONMENT_PREFIX_SEPARATORS: dict[str, str] = {'fr': '\u202f: '}
DEFAULT_ENVIRONMENT_PREFIX_SEPARATOR = ': '

# Kept identical to the frontend's parcel labels
# (`hierarchy:siteConditions.values.cultivation_environment`);
# tests/fixtures/timing_windows.json pins both.
ENVIRONMENT_LABELS: dict[str, dict[str, str]] = {
    'de': {
        ENVIRONMENT_OPEN_FIELD: 'Freiland',
        ENVIRONMENT_POLYTUNNEL: 'Folientunnel',
        ENVIRONMENT_GREENHOUSE: 'Gewächshaus',
    },
    'en': {
        ENVIRONMENT_OPEN_FIELD: 'Open field',
        ENVIRONMENT_POLYTUNNEL: 'Polytunnel',
        ENVIRONMENT_GREENHOUSE: 'Greenhouse',
    },
    'fr': {
        ENVIRONMENT_OPEN_FIELD: 'Plein champ',
        ENVIRONMENT_POLYTUNNEL: 'Tunnel',
        ENVIRONMENT_GREENHOUSE: 'Serre',
    },
    'es': {
        ENVIRONMENT_OPEN_FIELD: 'Campo abierto',
        ENVIRONMENT_POLYTUNNEL: 'Túnel',
        ENVIRONMENT_GREENHOUSE: 'Invernadero',
    },
    'it': {
        ENVIRONMENT_OPEN_FIELD: 'Pieno campo',
        ENVIRONMENT_POLYTUNNEL: 'Tunnel',
        ENVIRONMENT_GREENHOUSE: 'Serra',
    },
    'pt': {
        ENVIRONMENT_OPEN_FIELD: 'Ar livre',
        ENVIRONMENT_POLYTUNNEL: 'Túnel',
        ENVIRONMENT_GREENHOUSE: 'Estufa',
    },
    'sv': {
        ENVIRONMENT_OPEN_FIELD: 'Friland',
        ENVIRONMENT_POLYTUNNEL: 'Plasttunnel',
        ENVIRONMENT_GREENHOUSE: 'Växthus',
    },
    'nl': {
        ENVIRONMENT_OPEN_FIELD: 'Vollegrond',
        ENVIRONMENT_POLYTUNNEL: 'Foliekas',
        ENVIRONMENT_GREENHOUSE: 'Kas',
    },
}


def _language(language_code: str | None) -> str:
    code = (language_code or '').split('-')[0].lower()
    return code if code in _TEXT_FORMS else DEFAULT_TEXT_LANGUAGE


def format_window(window: TimingWindow, language_code: str | None = None) -> str:
    """The canonical text of one window, e.g. "Anfang März bis Mitte Mai" or "KW 10 bis 14".

    A window limited to one growing environment starts with its label:
    "Folientunnel: Anfang März bis Mitte April".
    """
    text = _format_range(window, language_code)
    if window.environment is None:
        return text
    language = _language(language_code)
    label = ENVIRONMENT_LABELS[language].get(window.environment)
    if not label:
        return text
    separator = ENVIRONMENT_PREFIX_SEPARATORS.get(language, DEFAULT_ENVIRONMENT_PREFIX_SEPARATOR)
    return f'{label}{separator}{text}'


def _format_range(window: TimingWindow, language_code: str | None) -> str:
    language = _language(language_code)
    forms = _TEXT_FORMS[language]
    if window.unit == UNIT_ISO_WEEK:
        if window.start_week == window.end_week:
            return forms.week.format(week=window.start_week)
        return forms.week_range.format(start=window.start_week, end=window.end_week)

    months = _MONTH_NAMES[language]
    start_month = months[window.start_month - 1]
    end_month = months[window.end_month - 1]
    if window.start_decade == DECADE_EARLY and window.end_decade == DECADE_LATE:
        if window.start_month == window.end_month:
            return start_month
        return forms.range.format(start=start_month, end=end_month)
    start_text = forms.decade_month[window.start_decade].format(month=start_month)
    if window.start_month == window.end_month and window.start_decade == window.end_decade:
        return start_text
    end_text = forms.decade_month[window.end_decade].format(month=end_month)
    return forms.range.format(start=start_text, end=end_text)


def format_windows(windows: Iterable[TimingWindow], language_code: str | None = None) -> str:
    """Several windows of one kind, joined with "; "."""
    return WINDOW_LIST_SEPARATOR.join(format_window(window, language_code) for window in windows)


# --------------------------------------------------------------------------
# Loading and inheritance helpers
# --------------------------------------------------------------------------

def sort_windows(windows: Iterable[TimingWindow]) -> list[TimingWindow]:
    """Group by kind in display order, then general before each environment.

    Keeps the given order within each group.
    """
    order = {kind: index for index, kind in enumerate(TIMING_WINDOW_KINDS)}
    environment_order = {
        None: 0,
        **{environment: index + 1 for index, environment in enumerate(TIMING_WINDOW_ENVIRONMENTS)},
    }
    unknown = len(environment_order)
    return sorted(windows, key=lambda window: (
        order.get(window.kind, len(order)),
        environment_order.get(window.environment, unknown),
    ))


def windows_by_kind(windows: Iterable[TimingWindow]) -> dict[str, list[TimingWindow]]:
    grouped: dict[str, list[TimingWindow]] = defaultdict(list)
    for window in windows:
        grouped[window.kind].append(window)
    return dict(grouped)


TimingWindowGroup = tuple[str, str | None]


def windows_by_group(
    windows: Iterable[TimingWindow],
) -> dict[TimingWindowGroup, list[TimingWindow]]:
    """Windows keyed by (kind, environment): the unit a Sorte inherits or overrides."""
    grouped: dict[TimingWindowGroup, list[TimingWindow]] = defaultdict(list)
    for window in windows:
        grouped[(window.kind, window.environment)].append(window)
    return dict(grouped)


def normalize_environment(environment: str | None) -> str | None:
    """A known growing environment, or ``None`` for an unknown or unset one."""
    return environment if environment in TIMING_WINDOW_ENVIRONMENTS else None


def applicable_windows(
    windows: Iterable[TimingWindow], environment: str | None,
) -> list[TimingWindow]:
    """The windows that apply in ``environment``, in the given order.

    Per kind: the windows limited to that environment when there are any,
    otherwise the general windows of the kind. An unknown environment
    (``None``) uses only the general windows, so a window limited to one
    environment never stands in for another. The planning hints and the
    sowing-month filter both go through here.
    """
    environment = normalize_environment(environment)
    window_list = list(windows)
    specific_kinds = {
        window.kind for window in window_list
        if environment is not None and window.environment == environment
    }
    return [
        window for window in window_list
        if window.environment == (environment if window.kind in specific_kinds else None)
    ]


TimingWindowIndex = dict[int, list[TimingWindow]]


def load_timing_window_index(
    crop_ids: Iterable[int] | None = None,
    *,
    project_id: int | None = None,
) -> TimingWindowIndex:
    """The crops' own windows (or a whole project's), keyed by crop id, in one query.

    Windows of a growing method are not the crop's own; see
    :func:`load_method_timing_window_index`.
    """
    from farm.models import CropTimingWindow

    queryset = CropTimingWindow.objects.filter(method__isnull=True).order_by(
        'crop_id', 'position', 'id',
    )
    if project_id is not None:
        queryset = queryset.filter(crop__project_id=project_id)
    if crop_ids is not None:
        queryset = queryset.filter(crop_id__in=list(crop_ids))
    index: TimingWindowIndex = defaultdict(list)
    for row in queryset:
        index[row.crop_id].append(TimingWindow.from_model(row))
    return {crop_id: sort_windows(windows) for crop_id, windows in index.items()}


def replace_crop_timing_windows(crop: Crop, windows: Sequence[TimingWindow]) -> None:
    """Make ``windows`` the crop's own windows, numbered per kind and environment as given.

    Use ``crop._pending_timing_windows`` and ``crop.save()`` instead when the
    change should show up in the crop's history.
    """
    from farm.models import CropTimingWindow

    CropTimingWindow.objects.filter(crop=crop, method__isnull=True).delete()
    _create_window_rows(crop, None, windows)


def _create_window_rows(
    crop: Crop, method: CropGrowingMethod | None, windows: Iterable[TimingWindow],
) -> None:
    from farm.models import CropTimingWindow

    positions: dict[TimingWindowGroup, int] = defaultdict(int)
    rows = []
    for window in windows:
        group = (window.kind, window.environment)
        rows.append(CropTimingWindow(
            crop=crop, method=method, position=positions[group], **window.model_kwargs(),
        ))
        positions[group] += 1
    if rows:
        CropTimingWindow.objects.bulk_create(rows)


# --------------------------------------------------------------------------
# Growing methods (#2912)
# --------------------------------------------------------------------------

MethodTimingWindowIndex = dict[int, list[TimingWindow]]


def load_method_timing_window_index(
    method_ids: Iterable[int] | None = None, *, project_id: int | None = None,
) -> MethodTimingWindowIndex:
    """The windows of the given growing methods (or of a whole project's), keyed by method id.

    One query; none for an empty list of methods.
    """
    from farm.models import CropTimingWindow

    rows = CropTimingWindow.objects.filter(method__isnull=False)
    if method_ids is not None:
        method_ids = list(method_ids)
        if not method_ids:
            return {}
        rows = rows.filter(method_id__in=method_ids)
    if project_id is not None:
        rows = rows.filter(crop__project_id=project_id)
    index: MethodTimingWindowIndex = defaultdict(list)
    rows = rows.order_by('method_id', 'position', 'id')
    for row in rows:
        index[row.method_id].append(TimingWindow.from_model(row))
    return {method_id: sort_windows(windows) for method_id, windows in index.items()}


def method_timing_windows(
    crop_windows: Iterable[TimingWindow], method_windows: Iterable[TimingWindow],
) -> list[TimingWindow]:
    """The windows a plan with a growing method uses, before environment applicability.

    Per kind: the method's windows when it has any of that kind, in every
    growing environment; otherwise the crop's effective windows of that kind.
    A method's general window therefore replaces the crop's polytunnel window
    of the same kind, because the method's windows describe a different
    season, not a different place.
    """
    method_list = list(method_windows)
    method_kinds = {window.kind for window in method_list}
    return sort_windows([
        *(window for window in crop_windows if window.kind not in method_kinds),
        *method_list,
    ])


def replace_method_timing_windows(
    method: CropGrowingMethod, windows: Sequence[TimingWindow],
) -> None:
    """Make ``windows`` the method's windows, numbered per kind and environment as given."""
    from farm.models import CropTimingWindow

    CropTimingWindow.objects.filter(method=method).delete()
    _create_window_rows(method.crop, method, windows)
