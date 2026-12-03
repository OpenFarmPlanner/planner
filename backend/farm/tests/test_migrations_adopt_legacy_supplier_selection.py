from datetime import UTC, datetime
from typing import ClassVar

import pytest
from django.apps.registry import Apps

from farm.tests.migration_base import MigrationTestBase


@pytest.mark.django_db
class TestAdoptLegacySupplierSelectionMigration(MigrationTestBase):
    migrate_from: ClassVar = [('farm', '0188_distinguish_planning_removal')]
    migrate_to: ClassVar = [('farm', '0189_adopt_legacy_supplier_selection')]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        project_model = apps.get_model('farm', 'Project')
        supplier_model = apps.get_model('farm', 'Supplier')
        crop_model = apps.get_model('farm', 'Crop')
        offer_model = apps.get_model('farm', 'CropSupplierData')
        project = project_model.objects.create(name='Legacy suppliers', slug='legacy-suppliers')
        other_project = project_model.objects.create(name='Other', slug='legacy-suppliers-other')

        def supplier(name: str, owner: object = project) -> object:
            return supplier_model.objects.create(
                project=owner, name=name, name_normalized=name.lower(), slug=name.lower(),
            )

        north, south, east = supplier('North'), supplier('South'), supplier('East')
        foreign = supplier('Foreign', other_project)

        def crop(name: str, **fields: object) -> object:
            return crop_model.objects.create(
                project=project, name=name, name_normalized=name.lower(), **fields,
            )

        def offers(target: object, *suppliers: object) -> None:
            for item in suppliers:
                offer_model.objects.create(
                    project=project, crop=target, supplier=item, supplier_name=item.name,
                )

        cls.ids = {
            'one_offer': crop('One offer', supplier=north),
            'several_offers': crop('Several offers', supplier=south),
            'explicit': crop('Explicit', supplier=north, selected_seed_demand_supplier=south),
            'no_offer': crop('Legacy only', supplier=east),
            'conflict': crop('Conflict', supplier=east),
            'foreign': crop('Foreign', supplier=foreign),
            'deleted': crop(
                'Deleted', supplier=north,
                deleted_at=datetime(2026, 1, 1, tzinfo=UTC),
            ),
            'unset': crop('Unset'),
        }
        offers(cls.ids['one_offer'], north)
        offers(cls.ids['several_offers'], north, south, east)
        offers(cls.ids['explicit'], north, south)
        offers(cls.ids['conflict'], north, south)
        offers(cls.ids['deleted'], north)
        offers(cls.ids['unset'], north, south)
        cls.ids = {key: value.pk for key, value in cls.ids.items()}
        cls.suppliers = {
            'north': north.pk, 'south': south.pk, 'east': east.pk, 'foreign': foreign.pk,
        }

    def crop(self, key: str) -> object:
        return self.new_apps.get_model('farm', 'Crop')._base_manager.get(pk=self.ids[key])

    def test_adopts_a_legacy_supplier_that_has_an_offer(self):
        for key, supplier in (
            ('one_offer', 'north'), ('several_offers', 'south'), ('deleted', 'north'),
        ):
            crop = self.crop(key)
            assert crop.selected_seed_demand_supplier_id == self.suppliers[supplier], key
            assert crop.supplier_id == self.suppliers[supplier], key

    def test_keeps_an_explicit_selection_that_differs(self):
        crop = self.crop('explicit')
        assert crop.selected_seed_demand_supplier_id == self.suppliers['south']
        assert crop.supplier_id == self.suppliers['north']

    def test_leaves_ambiguous_legacy_values_in_place_without_inventing_offers(self):
        offers = self.new_apps.get_model('farm', 'CropSupplierData').objects
        for key, supplier in (('no_offer', 'east'), ('conflict', 'east'), ('foreign', 'foreign')):
            crop = self.crop(key)
            assert crop.selected_seed_demand_supplier_id is None, key
            assert crop.supplier_id == self.suppliers[supplier], key
        assert not offers.filter(crop_id=self.ids['no_offer']).exists()
        assert offers.filter(crop_id=self.ids['conflict']).count() == 2

    def test_does_not_pick_one_of_several_offers_without_a_legacy_value(self):
        assert self.crop('unset').selected_seed_demand_supplier_id is None
