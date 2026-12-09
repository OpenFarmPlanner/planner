from datetime import date, timedelta
from typing import Any

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError, CommandParser
from django.utils import timezone

from accounts.registration_alerts import _deliver
from farm.services.data_growth import build_growth_report, format_growth_report


class Command(BaseCommand):
    help = (
        'Email the operators when an account created unusually many rows or hit rate limits '
        'unusually often on one UTC day, or a project or account nears its ceiling. '
        'Sends nothing when no threshold is crossed.'
    )

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument(
            '--day',
            help='UTC day to check (YYYY-MM-DD). Defaults to yesterday.',
        )

    def handle(self, *args: Any, **options: Any) -> None:
        day = self._day(options.get('day'))
        report = build_growth_report(day)
        if report.is_empty:
            self.stdout.write(f'No data-growth threshold crossed on {day.isoformat()}.')
            return
        body = format_growth_report(report)
        recipients = settings.OPERATOR_ALERT_EMAILS
        if not recipients:
            self.stdout.write(body)
            self.stdout.write('OPERATOR_ALERT_EMAILS is empty; no email sent.')
            return
        _deliver('[OpenFarmPlanner] Unusual data growth', body, recipients)
        self.stdout.write(f'Data-growth report for {day.isoformat()} sent.')

    @staticmethod
    def _day(value: str | None) -> date:
        if not value:
            return timezone.now().date() - timedelta(days=1)
        try:
            return date.fromisoformat(value)
        except ValueError as error:
            raise CommandError('--day must be YYYY-MM-DD.') from error
