from datetime import date
from decimal import Decimal
from typing import ClassVar
from uuid import uuid4

import pytest
from django.apps.registry import Apps
from django.contrib.auth import get_user_model
from django.db import connection
from django.utils import timezone
from rest_framework.test import APIClient

from farm.tests.migration_base import MigrationTestBase


class GraphicPositionLockFixture(MigrationTestBase):
    migrate_from: ClassVar = [('farm', '0185_entity_revision_actor_account')]

    @classmethod
    def seed_before_migration(cls, apps: Apps) -> None:
        def create(model_name, **fields):
            return apps.get_model('farm', model_name).objects.create(**fields)

        cls.user = apps.get_model(get_user_model()._meta.label).objects.create(
            username='legacy-graphic-editor',
        )
        cls.project = project = create('Project', name='Older Graphic', slug='older-graphic')
        create('ProjectMembership', project=project, user=cls.user, role='admin')
        today = timezone.localdate()
        cls.season = season = create(
            'Season', project=project, start_date=date(today.year, 1, 1),
            end_date=date(today.year, 12, 31),
        )
        cls.site = site = create(
            'Location', project=project, name='Farm', length_m=35, width_m=30,
            boundary_x=0, boundary_y=0,
        )
        cls.parcel = parcel = create(
            'Field', project=project, location=site, name='Parcel', length_m=15, width_m=10,
        )
        neighbor = create(
            'Field', project=project, location=site, name='Neighbor', length_m=10, width_m=4,
        )
        for field, x in ((parcel, 90), (neighbor, 320)):
            create('FieldLayout', project=project, location=site, field=field, x=x, y=54)
        areas = [
            create('Bed', project=project, field=parcel, name=name, length_m=5, width_m=1.2)
            for name in ('Individual bed', 'Layout bed')
        ]
        for bed, x in zip(areas, (12, 48), strict=True):
            create('BedLayout', project=project, location=site, bed=bed, x=x, y=18)
        crop = create('Crop', project=project, name='Test crop', name_normalized='test crop')
        cls.stem = str(uuid4())
        cls.individual = individual = create(
            'PlantingPlan', project=project, crop=crop, season=season, bed=areas[0],
            planting_date=today, actual_transplanting_date=today, individual_bed=True,
            individual_count=3, individual_positions=[{'id': cls.stem, 'x_m': 0.3, 'y_m': 1.0}],
        )
        cls.plan = plan = create(
            'PlantingPlan', project=project, crop=crop, season=season, bed=areas[1],
            planting_date=today, actual_sowing_date=today, area_usage_sqm=Decimal('1.00'),
            layout={'kind': 'area', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 0.5, 'length_m': 2.0},
        )
        create(
            'GrowingAreaGeometryVersion', project=project, bed=areas[0], parent_field=parcel,
            effective_from=season.start_date, origin='new_area', length_m=5, width_m=1.2,
            confirmed_area_sqm=Decimal('6.0'), measurement_basis='dimensions',
        )
        batch = create('BatchOperation', project=project, operation_type='crop_layout_change')
        create(
            'EntityRevision', project=project, batch_operation=batch, action='updated',
            entity_type='planting_plan', object_id=plan.pk,
            snapshot={'layout': plan.layout, 'actual_sowing_date': today.isoformat()},
        )
        lock = apps.get_model('farm', 'GraphicPositionLock')
        lock.objects.bulk_create([
            lock(location=site, field=parcel, target=f'field:{parcel.pk}'),
            lock(location=site, bed=areas[0], target=f'bed:{areas[0].pk}'),
            lock(location=site, plan=individual, target=f'plant:{cls.stem}'),
            lock(location=site, plan=plan, target=f'layout:{plan.pk}'),
        ])
        cls.lock_table = lock._meta.db_table
        cls.before = {
            name: list(apps.get_model('farm', name).objects.filter(project=project)
                       .order_by('pk').values())
            for name in (
                'Location', 'Field', 'Bed', 'FieldLayout', 'BedLayout', 'PlantingPlan',
                'GrowingAreaGeometryVersion', 'EntityRevision', 'BatchOperation',
            )
        }


@pytest.mark.django_db
class TestRemoveGraphicPositionLockMigration(GraphicPositionLockFixture):
    migrate_to: ClassVar = [('farm', '0186_remove_graphic_position_lock')]

    def test_discards_only_preferences_and_preserves_every_related_row(self):
        assert self.lock_table not in connection.introspection.table_names()
        for name, old_rows in self.before.items():
            rows = self.new_apps.get_model('farm', name).objects.filter(project_id=self.project.pk)
            assert list(rows.order_by('pk').values()) == old_rows


@pytest.mark.django_db
class TestUpgradedGraphicPositionLockAPI(GraphicPositionLockFixture):
    migrate_to = None

    def test_can_move_previously_locked_areas_stems_and_crop_layouts_after_upgrade(self):
        client = APIClient()
        client.force_authenticate(user=get_user_model().objects.get(pk=self.user.pk))
        client.defaults['HTTP_X_PROJECT_ID'] = str(self.project.pk)
        client.defaults['HTTP_X_SEASON_ID'] = str(self.season.pk)
        site_url = f'/openfarmplanner/api/locations/{self.site.pk}/'
        layouts_url = f'{site_url}layouts/'
        original = client.get(layouts_url).json()
        assert 'position_locks' not in original
        assert client.patch(f'{site_url}position-locks/', {}, format='json').status_code == 404
        moved = client.patch(layouts_url, {
            'kind': 'field', 'parent': self.site.pk, 'revision': original['move_revision'],
            'ids': [self.parcel.pk], 'inferred': [], 'dx': 18, 'dy': 0,
        }, format='json')
        assert moved.status_code == 200, moved.data
        assert moved.json()['bed_layouts'] == original['bed_layouts']
        undo = client.post(f"/openfarmplanner/api/history/batch/{moved.data['batch_id']}/revert/")
        assert undo.status_code == 200, undo.data

        def bed_positions(layouts):
            return {
                bed['bed']: (bed['field_id'], bed['x'], bed['y']) for bed in layouts['bed_layouts']
            }

        scene_layouts = client.get(layouts_url).json()
        beds = self.before['BedLayout']
        moved_beds = client.patch(layouts_url, {
            'kind': 'bed', 'parent': self.parcel.pk, 'revision': scene_layouts['move_revision'],
            'ids': [bed['bed_id'] for bed in beds], 'inferred': [], 'dx': 8, 'dy': 12,
        }, format='json')
        assert moved_beds.status_code == 200, moved_beds.data
        assert moved_beds.json()['field_layouts'] == scene_layouts['field_layouts']
        undo_beds = client.post(
            f"/openfarmplanner/api/history/batch/{moved_beds.data['batch_id']}/revert/",
        )
        assert undo_beds.status_code == 200, undo_beds.data
        assert bed_positions(client.get(layouts_url).json()) == bed_positions(scene_layouts)
        redo_beds = client.post(
            f"/openfarmplanner/api/history/batch/{undo_beds.data['batch_id']}/revert/",
        )
        assert redo_beds.status_code == 200, redo_beds.data
        assert bed_positions(client.get(layouts_url).json()) == bed_positions(moved_beds.json())
        undone_again = client.post(
            f"/openfarmplanner/api/history/batch/{redo_beds.data['batch_id']}/revert/",
        )
        assert undone_again.status_code == 200, undone_again.data

        footprints = [
            {'kind': 'field', 'id': self.parcel.pk, 'x': 5, 'y': 3, 'width': 10, 'height': 15},
            {'kind': 'field', 'id': self.before['Field'][1]['id'],
             'x': 320 / 18, 'y': 3, 'width': 4, 'height': 10},
            *({'kind': 'bed', 'id': bed['bed_id'], 'x': 5 + bed['x'] / 16,
               'y': 3 + bed['y'] * 15 / 226, 'width': 1.2, 'height': 5} for bed in beds),
        ]
        plans_url = '/openfarmplanner/api/planting-plans/'
        translated = client.post(f'{plans_url}{self.individual.pk}/graphic-translation/', {
            'placement_updated_at': self.individual.updated_at.isoformat(),
            'scene': {
                'location': self.site.pk, 'origin_x': 0, 'origin_y': 0, 'footprints': footprints,
            },
            'stems': [self.stem], 'dx_m': 0.2, 'dy_m': 0,
        }, format='json')
        assert translated.status_code == 200, translated.data
        assert translated.data['plan']['individual_positions'] == [
            {'id': self.stem, 'x_m': 0.5, 'y_m': 1.0},
        ]
        assert translated.data['plan']['individual_count'] == 3

        placement = f'{plans_url}{self.plan.pk}/layout-placement/'
        proposal = {
            'layout': {**self.plan.layout, 'y_m': 0.25},
            'expected_updated_at': self.plan.updated_at.isoformat(),
        }
        preview = client.post(placement, proposal, format='json')
        assert preview.status_code == 200, preview.data
        confirmed = client.post(placement, {
            **proposal, 'confirmed_allocation': preview.data['after'],
        }, format='json')
        assert confirmed.status_code == 200, confirmed.data
        assert Decimal(confirmed.data['layout']['y_m']) == Decimal('0.25')
        assert confirmed.data['actual_sowing_date'] == self.plan.actual_sowing_date.isoformat()
