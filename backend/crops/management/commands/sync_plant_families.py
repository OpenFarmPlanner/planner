"""Idempotently sync accepted vascular plant families from the pinned WFO snapshot."""

from __future__ import annotations

from django.core.management.base import BaseCommand
from django.db import transaction

from crops.models import PlantFamily, PlantFamilyTranslation
from crops.plant_families import (
    load_vascular_plant_family_source,
    sync_vascular_plant_families,
)


class Command(BaseCommand):
    help = (
        'Idempotently populate accepted vascular plant families and missing '
        'attested translations from the pinned CC0 WFO catalogue without '
        'overwriting existing family metadata or translations.'
    )

    def add_arguments(self, parser) -> None:
        parser.add_argument(
            '--dry-run',
            action='store_true',
            help='Report pending additions without writing to the database.',
        )

    def handle(self, *args, **options) -> None:
        dry_run = bool(options['dry_run'])
        source = load_vascular_plant_family_source()['source']
        with transaction.atomic():
            stats = sync_vascular_plant_families(
                PlantFamily,
                PlantFamilyTranslation,
                dry_run=dry_run,
            )
        prefix = '[dry-run] ' if dry_run else ''
        self.stdout.write(
            f"{prefix}WFO {source['version']} ({source['total_families']} vascular families): "
            f'{stats.families_created} families created, '
            f'{stats.families_existing} existing; '
            f'{stats.translations_created} translations created, '
            f'{stats.translations_existing} existing.'
        )
