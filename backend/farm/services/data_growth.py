"""Daily data-growth report for the operators (#2379).

Run once a day by `check_data_growth` (scheduled in the Ops repo). It lists
only ids and counts, never names, emails or content, and returns an empty
report when nothing crossed a threshold, so no email is sent then.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta

from django.conf import settings
from django.db.models import Count

from config.throttle_log import throttled_accounts
from farm.models import Crop, EntityRevision, ProjectMembership
from farm.services.data_ceilings import crop_limit, project_limit


@dataclass(frozen=True)
class GrowthReport:
    day: date
    # account id -> rows it created that day (recorded creations in project history)
    busy_accounts: dict[int, int] = field(default_factory=dict)
    # account id -> requests refused with 429 that day
    throttled_accounts: dict[int, int] = field(default_factory=dict)
    # project id -> active crops, for projects above the alert share of the crop ceiling
    large_projects: dict[int, int] = field(default_factory=dict)
    # account id -> administered projects, above the alert share of the project ceiling
    accounts_near_project_limit: dict[int, int] = field(default_factory=dict)

    @property
    def is_empty(self) -> bool:
        return not (
            self.busy_accounts or self.throttled_accounts
            or self.large_projects or self.accounts_near_project_limit
        )


def _day_bounds(day: date) -> tuple[datetime, datetime]:
    start = datetime.combine(day, time.min, tzinfo=UTC)
    return start, start + timedelta(days=1)


def _share_threshold(limit: int) -> int:
    return max(1, int(limit * settings.GROWTH_ALERT_CEILING_SHARE) + 1)


def _busy_accounts(day: date) -> dict[int, int]:
    start, end = _day_bounds(day)
    rows = (
        EntityRevision.objects.order_by()
        .filter(
            created_at__gte=start, created_at__lt=end,
            action=EntityRevision.ACTION_CREATED, actor_account__isnull=False,
        )
        .values('actor_account')
        .annotate(rows=Count('pk'))
        .filter(rows__gte=settings.GROWTH_ALERT_ROWS_PER_DAY)
    )
    return {row['actor_account']: row['rows'] for row in rows}


def _large_projects() -> dict[int, int]:
    rows = (
        Crop.objects.order_by()
        .filter(project__deleted_at__isnull=True)
        .values('project_id')
        .annotate(crops=Count('pk'))
        .filter(crops__gte=_share_threshold(crop_limit()))
    )
    return {row['project_id']: row['crops'] for row in rows}


def _accounts_near_project_limit() -> dict[int, int]:
    rows = (
        ProjectMembership.objects.order_by()
        .filter(role=ProjectMembership.ROLE_ADMIN, project__deleted_at__isnull=True)
        .values('user_id')
        .annotate(projects=Count('pk'))
        .filter(projects__gte=_share_threshold(project_limit()))
    )
    return {row['user_id']: row['projects'] for row in rows}


def build_growth_report(day: date) -> GrowthReport:
    """What crossed a threshold on the UTC day `day`, plus current ceiling usage."""
    return GrowthReport(
        day=day,
        busy_accounts=_busy_accounts(day),
        throttled_accounts=throttled_accounts(day),
        large_projects=_large_projects(),
        accounts_near_project_limit=_accounts_near_project_limit(),
    )


def _section(title: str, rows: dict[int, int], label: str) -> list[str]:
    if not rows:
        return []
    lines = [f'{title}:']
    lines.extend(
        f'  {label} {key}: {value}'
        for key, value in sorted(rows.items(), key=lambda item: (-item[1], item[0]))
    )
    return [*lines, '']


def format_growth_report(report: GrowthReport) -> str:
    share = f'{settings.GROWTH_ALERT_CEILING_SHARE:.0%}'
    lines = [
        f'Day (UTC): {report.day.isoformat()}',
        f'Environment: {settings.DEPLOYMENT_ENVIRONMENT}',
        '',
        *_section(
            f'Accounts that created at least {settings.GROWTH_ALERT_ROWS_PER_DAY} rows',
            report.busy_accounts, 'account',
        ),
        *_section(
            f'Accounts refused with 429 at least {settings.GROWTH_ALERT_THROTTLED_PER_DAY} times',
            report.throttled_accounts, 'account',
        ),
        *_section(
            f'Projects above {share} of the {crop_limit()}-crop ceiling',
            report.large_projects, 'project',
        ),
        *_section(
            f'Accounts above {share} of the {project_limit()}-project ceiling',
            report.accounts_near_project_limit, 'account',
        ),
        'Containment stays manual: deactivate the account or revoke its tokens.',
        'Details: docs/account-trust-levels.md#data-growth-guard-rails',
    ]
    return '\n'.join(lines)
