from decimal import Decimal
from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase

FROM: list[tuple[str, str]] = [('farm', '0210_public_crop_change_proposal_closed_status')]
TO: list[tuple[str, str]] = [('farm', '0211_expected_yield_three_decimals')]

EXISTING_VALUES: tuple[tuple[str, Decimal | None], ...] = (
    ('none', None),
    ('zero', Decimal('0.00')),
    ('small', Decimal('0.01')),
    ('typical', Decimal('1.23')),
    ('large', Decimal('99999999.99')),
)


def _seed(cls: type, apps: Apps) -> None:
    Project = apps.get_model('farm', 'Project')
    Crop = apps.get_model('farm', 'Crop')
    PublicCrop = apps.get_model('farm', 'PublicCrop')

    cls.project = Project.objects.create(
        name='Expected yield migration',
        slug='expected-yield-three-decimals',
    )
    cls.crop_ids = {}
    cls.public_crop_ids = {}
    for label, value in EXISTING_VALUES:
        crop = Crop.objects.create(
            project=cls.project,
            name=f'Migration crop {label}',
            name_normalized=f'migration crop {label}',
            variety='',
            variety_normalized=None,
            harvest_method='per_plant' if value is not None else '',
            expected_yield=value,
        )
        public_crop = PublicCrop.objects.create(
            name=f'Migration public {label}',
            name_normalized=f'migration public {label}',
            variety='',
            variety_normalized='',
            status='published',
            harvest_method='per_plant' if value is not None else '',
            expected_yield=value,
        )
        cls.crop_ids[label] = crop.pk
        cls.public_crop_ids[label] = public_crop.pk


@pytest.mark.django_db
class TestExpectedYieldThreeDecimalsMigration(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        _seed(cls, apps)

    def test_existing_crop_and_public_crop_values_are_unchanged(self) -> None:
        Crop = self.new_apps.get_model('farm', 'Crop')
        PublicCrop = self.new_apps.get_model('farm', 'PublicCrop')

        for label, expected in EXISTING_VALUES:
            crop = Crop.objects.get(pk=self.crop_ids[label])
            public_crop = PublicCrop.objects.get(pk=self.public_crop_ids[label])
            assert crop.expected_yield == expected
            assert public_crop.expected_yield == expected

    def test_three_decimal_values_and_eight_whole_digits_persist(self) -> None:
        Crop = self.new_apps.get_model('farm', 'Crop')
        PublicCrop = self.new_apps.get_model('farm', 'PublicCrop')

        for label, value in (
            ('saffron', Decimal('0.001')),
            ('herb_small', Decimal('0.004')),
            ('herb_dried', Decimal('0.012')),
            ('three_dec', Decimal('1.234')),
            ('max_value', Decimal('99999999.999')),
        ):
            crop = Crop.objects.create(
                project_id=self.project.pk,
                name=f'Post migration crop {label}',
                name_normalized=f'post migration crop {label}',
                variety='',
                variety_normalized=None,
                harvest_method='per_plant',
                expected_yield=value,
            )
            public_crop = PublicCrop.objects.create(
                name=f'Post migration public {label}',
                name_normalized=f'post migration public {label}',
                variety='',
                variety_normalized='',
                status='published',
                harvest_method='per_plant',
                expected_yield=value,
            )
            assert Crop.objects.get(pk=crop.pk).expected_yield == value
            assert PublicCrop.objects.get(pk=public_crop.pk).expected_yield == value


@pytest.mark.django_db(transaction=True)
class TestExpectedYieldThreeDecimalsMigrationReverse(MigrationTestBase):
    migrate_from: ClassVar = FROM
    migrate_to: ClassVar = TO

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        _seed(cls, apps)

    def test_reversing_preserves_two_decimal_values(self) -> None:
        reverted_apps = self.migrate_to_state(FROM)
        Crop = reverted_apps.get_model('farm', 'Crop')
        PublicCrop = reverted_apps.get_model('farm', 'PublicCrop')

        for label, expected in EXISTING_VALUES:
            crop = Crop.objects.get(pk=self.crop_ids[label])
            public_crop = PublicCrop.objects.get(pk=self.public_crop_ids[label])
            assert crop.expected_yield == expected
            assert public_crop.expected_yield == expected
