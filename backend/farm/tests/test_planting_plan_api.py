from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.test import APIClient

from crops.models import CropSpecies, CropSpeciesTranslation
from farm.models import (
    BatchOperation,
    Bed,
    Crop,
    CropLoss,
    EntityRevision,
    Field,
    GrowingAreaGeometryVersion,
    HarvestAllocation,
    Location,
    PlantingPlan,
    Project,
    ProjectMembership,
    Season,
    Task,
)
from farm.services.crop_inheritance import GeneralCropIdentityConflict
from farm.services.demo_project import DEMO_PROJECT_DESCRIPTION
from farm.services.seed_demand import compute_plan_requirement

User = get_user_model()


@pytest.mark.django_db
def test_planting_plan_list_includes_crop_propagation_metadata():
    user = User.objects.create_user(
        username='calendar-user',
        email='calendar@example.com',
        password='testpass',
        is_active=True,
    )
    project = Project.objects.create(name='Calendar Project', slug='calendar-project')
    ProjectMembership.objects.create(user=user, project=project, role='admin')

    location = Location.objects.create(name='Hof', project=project)
    field = Field.objects.create(name='Nordfeld', location=location, project=project)
    bed = Bed.objects.create(name='Beet A', field=field, project=project)
    crop = Crop.objects.create(
        name='Salat',
        variety='Bijella',
        propagation_duration_days=25,
        cultivation_type='pre_cultivation',
        cultivation_types=['pre_cultivation', 'direct_sowing'],
        display_color='#00aa44',
        growth_duration_days=50,
        harvest_duration_days=7,
        project=project,
    )
    PlantingPlan.objects.create(
        crop=crop,
        bed=bed,
        planting_date=date(2026, 5, 10),
        project=project,
    )

    client = APIClient()
    client.force_authenticate(user=user)
    client.defaults['HTTP_X_PROJECT_ID'] = str(project.id)

    response = client.get('/openfarmplanner/api/planting-plans/')

    assert response.status_code == 200
    row = response.json()['results'][0]
    assert row['crop_name'] == 'Salat'
    assert row['crop_display_name'] == 'Salat'
    assert row['crop_display_language_code'] == ''
    assert row['crop_variety'] == 'Bijella'
    assert row['crop_display_color'] == '#00aa44'
    assert row['crop_propagation_duration_days'] == 25
    assert row['crop_cultivation_type'] == 'pre_cultivation'
    assert row['crop_cultivation_types'] == ['pre_cultivation', 'direct_sowing']


@pytest.mark.django_db
def test_planting_plan_list_localizes_linked_crop_species_name():
    user = User.objects.create_user(
        username='localized-plan-user',
        email='localized-plan@example.com',
        password='testpass',
        is_active=True,
    )
    project = Project.objects.create(name='Localized Project', slug='localized-project')
    ProjectMembership.objects.create(user=user, project=project, role='admin')

    species = CropSpecies.objects.get(name_normalized='karotte')
    CropSpeciesTranslation.objects.update_or_create(
        species=species,
        language_code='de',
        defaults={'common_name': 'Karotte'},
    )
    CropSpeciesTranslation.objects.update_or_create(
        species=species,
        language_code='en',
        defaults={'common_name': 'Carrot'},
    )
    location = Location.objects.create(name='Hof', project=project)
    field = Field.objects.create(name='Nordfeld', location=location, project=project)
    bed = Bed.objects.create(name='Beet A', field=field, project=project)
    crop = Crop.objects.create(
        name='Karotte',
        variety='Nantaise 2',
        crop_species=species,
        project=project,
    )
    PlantingPlan.objects.create(
        crop=crop,
        bed=bed,
        planting_date=date(2026, 3, 12),
        project=project,
    )

    client = APIClient()
    client.force_authenticate(user=user)
    client.defaults['HTTP_X_PROJECT_ID'] = str(project.id)

    response = client.get('/openfarmplanner/api/planting-plans/', HTTP_ACCEPT_LANGUAGE='en')

    assert response.status_code == 200
    row = response.json()['results'][0]
    assert row['crop_name'] == 'Karotte'
    assert row['crop_display_name'] == 'Carrot'
    assert row['crop_display_language_code'] == 'en'
    assert row['crop_variety'] == 'Nantaise 2'


@pytest.mark.django_db
def test_planting_plan_list_localizes_legacy_demo_crop_names():
    user = User.objects.create_user(
        username='legacy-demo-plan-user',
        email='legacy-demo-plan@example.com',
        password='testpass',
        is_active=True,
    )
    project = Project.objects.create(
        name='Legacy Demo Project',
        slug='legacy-demo-project',
        description=DEMO_PROJECT_DESCRIPTION,
    )
    ProjectMembership.objects.create(user=user, project=project, role='admin')

    species = CropSpecies.objects.get(name='Rote Rübe')
    CropSpeciesTranslation.objects.update_or_create(
        species=species,
        language_code='en',
        defaults={'common_name': 'Beetroot'},
    )
    location = Location.objects.create(name='Hof', project=project)
    field = Field.objects.create(name='Nordfeld', location=location, project=project)
    bed = Bed.objects.create(name='Beet A', field=field, project=project)
    crop = Crop.objects.create(name='Rote Bete', variety='Robuschka', project=project)
    PlantingPlan.objects.create(
        crop=crop,
        bed=bed,
        planting_date=date(2026, 3, 12),
        project=project,
    )

    client = APIClient()
    client.force_authenticate(user=user)
    client.defaults['HTTP_X_PROJECT_ID'] = str(project.id)

    response = client.get('/openfarmplanner/api/planting-plans/', HTTP_ACCEPT_LANGUAGE='en')

    assert response.status_code == 200
    row = response.json()['results'][0]
    assert row['crop_name'] == 'Rote Bete'
    assert row['crop_display_name'] == 'Beetroot'
    assert row['crop_display_language_code'] == 'en'


@pytest.mark.django_db
def test_planting_plan_list_serializes_uncomputable_harvest_dates_as_null():
    user = User.objects.create_user(
        username='harvest-date-user',
        email='harvest-date@example.com',
        password='testpass',
        is_active=True,
    )
    project = Project.objects.create(name='Harvest Date Project', slug='harvest-date-project')
    ProjectMembership.objects.create(user=user, project=project, role='admin')

    location = Location.objects.create(name='Hof', project=project)
    field = Field.objects.create(name='Nordfeld', location=location, project=project)
    bed = Bed.objects.create(name='Beet A', field=field, project=project)
    planting_date = date(2026, 4, 1)
    complete_crop = Crop.objects.create(
        name='Complete',
        growth_duration_days=30,
        harvest_duration_days=7,
        project=project,
    )
    missing_crop = Crop.objects.create(name='Missing', project=project)
    partial_crop = Crop.objects.create(
        name='Partial',
        growth_duration_days=20,
        project=project,
    )
    complete_plan = PlantingPlan.objects.create(
        crop=complete_crop,
        bed=bed,
        planting_date=planting_date,
        project=project,
    )
    missing_plan = PlantingPlan.objects.create(
        crop=missing_crop,
        bed=bed,
        planting_date=planting_date,
        project=project,
    )
    partial_plan = PlantingPlan.objects.create(
        crop=partial_crop,
        bed=bed,
        planting_date=planting_date,
        project=project,
    )

    PlantingPlan.objects.filter(pk=missing_plan.pk).update(
        harvest_date=planting_date,
        harvest_end_date=planting_date,
    )
    PlantingPlan.objects.filter(pk=partial_plan.pk).update(
        harvest_end_date=planting_date + timedelta(days=20),
    )

    client = APIClient()
    client.force_authenticate(user=user)
    client.defaults['HTTP_X_PROJECT_ID'] = str(project.id)

    response = client.get('/openfarmplanner/api/planting-plans/')

    assert response.status_code == 200
    rows_by_id = {row['id']: row for row in response.json()['results']}
    assert rows_by_id[complete_plan.id]['harvest_date'] == '2026-05-01'
    assert rows_by_id[complete_plan.id]['harvest_end_date'] == '2026-05-08'
    assert rows_by_id[missing_plan.id]['harvest_date'] is None
    assert rows_by_id[missing_plan.id]['harvest_end_date'] is None
    assert rows_by_id[partial_plan.id]['harvest_date'] == '2026-04-21'
    assert rows_by_id[partial_plan.id]['harvest_end_date'] is None


@pytest.mark.django_db
def test_planting_plan_can_be_saved_as_draft_with_only_crop():
    """A planting plan can be created with just a crop selected — the user
    should be able to leave bed/planting_date/cultivation_type for later
    without losing what they've already entered. Downstream endpoints
    (calendar, seed demand, yield calendar) must tolerate such a record."""
    user = User.objects.create_user(
        username='draft-user',
        email='draft@example.com',
        password='testpass',
        is_active=True,
    )
    project = Project.objects.create(name='Draft Project', slug='draft-project')
    ProjectMembership.objects.create(user=user, project=project, role='admin')

    crop = Crop.objects.create(
        name='Mais',
        variety='Rot',
        propagation_duration_days=21,
        cultivation_type='direct_sowing',
        cultivation_types=['direct_sowing'],
        project=project,
    )

    season = Season.objects.create(
        project=project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
    )

    client = APIClient()
    client.force_authenticate(user=user)
    client.defaults['HTTP_X_PROJECT_ID'] = str(project.id)
    client.defaults['HTTP_X_SEASON_ID'] = str(season.id)

    create_response = client.post(
        '/openfarmplanner/api/planting-plans/',
        data={'crop': crop.id},
    )
    assert create_response.status_code == 201, create_response.content
    body = create_response.json()
    assert body['bed'] is None
    assert body['bed_name'] is None
    assert body['planting_date'] is None
    assert body['cultivation_type'] == ''

    plan = PlantingPlan.objects.get(pk=body['id'])
    assert plan.cultivation_type == ''
    assert str(plan) == 'Mais in – - –'

    seed_demand_response = client.get('/openfarmplanner/api/seed-demand/')
    assert seed_demand_response.status_code == 200

    yield_calendar_response = client.get('/openfarmplanner/api/yield-calendar/')
    assert yield_calendar_response.status_code == 200

    list_response = client.get('/openfarmplanner/api/planting-plans/')
    assert list_response.status_code == 200
    assert list_response.json()['results'][0]['id'] == plan.id


@pytest.mark.django_db
def test_planting_plan_can_be_saved_as_draft_with_only_bed():
    """The reverse of the crop-only draft: a bed can be chosen before a
    crop, and the record must still serialize/str() without crashing on
    the now-absent crop."""
    user = User.objects.create_user(
        username='draft-bed-user',
        email='draft-bed@example.com',
        password='testpass',
        is_active=True,
    )
    project = Project.objects.create(name='Draft Bed Project', slug='draft-bed-project')
    ProjectMembership.objects.create(user=user, project=project, role='admin')

    location = Location.objects.create(name='Hof', project=project)
    field = Field.objects.create(name='Nordfeld', location=location, project=project)
    bed = Bed.objects.create(name='Beet A', field=field, project=project)
    season = Season.objects.create(
        project=project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
    )

    client = APIClient()
    client.force_authenticate(user=user)
    client.defaults['HTTP_X_PROJECT_ID'] = str(project.id)
    client.defaults['HTTP_X_SEASON_ID'] = str(season.id)

    create_response = client.post(
        '/openfarmplanner/api/planting-plans/',
        data={'bed': bed.id},
    )
    assert create_response.status_code == 201, create_response.content
    body = create_response.json()
    assert body['crop'] is None
    assert body['crop_name'] is None
    assert body['bed'] == bed.id

    plan = PlantingPlan.objects.get(pk=body['id'])
    assert str(plan) == '– in Beet A - –'

    seed_demand_response = client.get('/openfarmplanner/api/seed-demand/')
    assert seed_demand_response.status_code == 200

    yield_calendar_response = client.get('/openfarmplanner/api/yield-calendar/')
    assert yield_calendar_response.status_code == 200


@pytest.mark.django_db
def test_planting_plan_without_crop_or_bed_is_rejected():
    """The backend keeps a minimal integrity floor even though the frontend
    also blocks this: at least one of crop/bed is required."""
    user = User.objects.create_user(
        username='draft-empty-user',
        email='draft-empty@example.com',
        password='testpass',
        is_active=True,
    )
    project = Project.objects.create(name='Draft Empty Project', slug='draft-empty-project')
    ProjectMembership.objects.create(user=user, project=project, role='admin')

    client = APIClient()
    client.force_authenticate(user=user)
    client.defaults['HTTP_X_PROJECT_ID'] = str(project.id)

    create_response = client.post('/openfarmplanner/api/planting-plans/', data={})
    assert create_response.status_code == 400, create_response.content


def _season_boundary_fixture(slug: str) -> tuple[APIClient, Project, Crop, Season]:
    """A project with a non-calendar-aligned season and one crop."""
    user = User.objects.create_user(
        username=f'{slug}-user',
        email=f'{slug}@example.com',
        password='testpass',
        is_active=True,
    )
    project = Project.objects.create(name=f'{slug} Project', slug=f'{slug}-project')
    ProjectMembership.objects.create(user=user, project=project, role='admin')
    crop = Crop.objects.create(name='Mais', variety='', project=project)
    season = Season.objects.create(
        project=project,
        start_date=date(2025, 9, 1),
        end_date=date(2026, 8, 31),
    )
    client = APIClient()
    client.force_authenticate(user=user)
    client.defaults['HTTP_X_PROJECT_ID'] = str(project.id)
    client.defaults['HTTP_X_SEASON_ID'] = str(season.id)
    return client, project, crop, season


@pytest.mark.django_db
def test_planting_plan_create_rejects_planting_date_outside_active_season():
    client, _project, crop, _season = _season_boundary_fixture('season-create-oob')

    response = client.post(
        '/openfarmplanner/api/planting-plans/',
        data={'crop': crop.id, 'planting_date': '2025-03-15'},
    )

    assert response.status_code == 400, response.content
    body = response.json()
    assert body['planting_date'] == [
        'The planting date must fall within the season (2025-09-01 – 2026-08-31).',
    ]
    assert body['code'] == 'validation_error'
    assert body['field_errors'] == {'planting_date': [{
        'code': 'planting_date_outside_season', 'start': '2025-09-01', 'end': '2026-08-31',
    }]}


def _field_error_codes(response) -> dict[str, list[str]]:
    assert response.status_code == 400, response.content
    body = response.json()
    assert body['code'] == 'validation_error'
    assert set(body['field_errors']) <= set(body) - {'code', 'field_errors'}
    return {
        field: [entry['code'] if isinstance(entry, dict) else entry for entry in entries]
        for field, entries in body['field_errors'].items()
    }


@pytest.mark.django_db
def test_planting_plan_rejection_names_a_perennial_crop_without_lifespan():
    client, project, _crop, _season = _season_boundary_fixture('perennial-no-lifespan')
    perennial = Crop.objects.create(
        name='Spargel', project=project, life_cycle='perennial', planning_type='perennial',
    )

    response = client.post(
        '/openfarmplanner/api/planting-plans/',
        data={'crop': perennial.id, 'planting_date': '2026-04-01'},
    )

    assert _field_error_codes(response) == {'crop': ['productive_lifespan_missing']}
    assert response.json()['crop'] == [
        'Enter a crop removal date or set a productive lifespan on the crop.',
    ]


@pytest.mark.django_db
def test_planting_plan_rejection_codes_a_crop_removal_before_planting():
    client, project, _crop, _season = _season_boundary_fixture('perennial-early-clearing')
    perennial = Crop.objects.create(
        name='Rhabarber', project=project, life_cycle='perennial', planning_type='perennial',
        standing_time_years=5,
    )

    response = client.post(
        '/openfarmplanner/api/planting-plans/',
        data={'crop': perennial.id, 'planting_date': '2026-04-01', 'clearing_date': '2026-03-01'},
    )

    assert _field_error_codes(response) == {'clearing_date': ['clearing_before_planting']}


@pytest.mark.django_db
def test_planting_plan_rejection_codes_a_deleted_crop_and_a_foreign_bed():
    client, project, crop, season = _season_boundary_fixture('plan-missing-related')
    plan = PlantingPlan.objects.create(
        project=project, season=season, crop=crop, planting_date=date(2026, 4, 1),
    )
    missing_crop_id = crop.id + 1000
    other = Project.objects.create(name='Other', slug='plan-missing-related-other')
    location = Location.objects.create(name='Other site', project=other)
    foreign_bed = Bed.objects.create(
        name='Foreign', project=other,
        field=Field.objects.create(name='Other plot', location=location, project=other),
    )

    missing = client.patch(
        f'/openfarmplanner/api/planting-plans/{plan.id}/', data={'crop': missing_crop_id},
        format='json',
    )
    foreign = client.patch(
        f'/openfarmplanner/api/planting-plans/{plan.id}/', data={'bed': foreign_bed.id},
        format='json',
    )

    assert _field_error_codes(missing) == {'crop': ['does_not_exist']}
    assert missing.json()['crop'] == [f'Invalid pk "{missing_crop_id}" - object does not exist.']
    assert _field_error_codes(foreign) == {'bed': ['project_mismatch']}


@pytest.mark.django_db
def test_planting_plan_rejection_reports_number_limits_with_the_limit():
    client, _project, crop, _season = _season_boundary_fixture('plan-number-limit')

    response = client.post(
        '/openfarmplanner/api/planting-plans/',
        data={'crop': crop.id, 'planting_date': '2026-04-01', 'row_count': -1},
        format='json',
    )

    assert response.status_code == 400, response.content
    assert response.json()['field_errors'] == {'row_count': [{'code': 'min_value', 'limit': 1}]}


@pytest.mark.django_db
def test_planting_plan_create_accepts_planting_date_inside_active_season():
    client, _project, crop, season = _season_boundary_fixture('season-create-ok')

    response = client.post(
        '/openfarmplanner/api/planting-plans/',
        data={'crop': crop.id, 'planting_date': '2025-10-01'},
    )

    assert response.status_code == 201, response.content
    plan = PlantingPlan.objects.get(pk=response.json()['id'])
    assert plan.season_id == season.id


@pytest.mark.django_db
@pytest.mark.parametrize('method', ['put', 'patch'])
def test_saved_plan_swaps_its_planned_date_for_an_actual_start_before_the_season(method):
    """A recorded start replaces the planned date in one write and one history step (#2772)."""
    client, _project, crop, _season = _season_boundary_fixture(f'season-record-{method}')
    created = client.post('/openfarmplanner/api/planting-plans/', {
        'crop': crop.id, 'planting_date': '2025-10-01', 'cultivation_type': 'direct_sowing',
    }, format='json')
    assert created.status_code == 201, created.content
    plan = PlantingPlan.objects.get(pk=created.json()['id'])
    url = f'/openfarmplanner/api/planting-plans/{plan.id}/'
    steps = EntityRevision.objects.filter(entity_type='planting_plan', object_id=plan.id)
    original = steps.latest('id')
    payload = {'planting_date': None, 'actual_sowing_date': '2022-12-19'}
    if method == 'put':
        payload = {'crop': crop.id, 'cultivation_type': 'direct_sowing', **payload}

    response = getattr(client, method)(url, data=payload, format='json')

    assert response.status_code == 200, response.content
    plan.refresh_from_db()
    assert (plan.planting_date, plan.actual_sowing_date) == (None, date(2022, 12, 19))
    assert steps.count() == 2

    undone = client.post(
        '/openfarmplanner/api/history/project/restore/', {'history_id': original.pk}, format='json',
    )
    assert undone.status_code == 200, undone.content
    plan.refresh_from_db()
    assert (plan.planting_date, plan.actual_sowing_date) == (date(2025, 10, 1), None)


@pytest.mark.django_db
def test_clearing_the_planned_date_is_not_checked_against_the_replaced_date():
    """A plan whose planned date no longer fits its season can still drop that date (#2772)."""
    client, project, crop, season = _season_boundary_fixture('season-clear-stale')
    plan = PlantingPlan.objects.create(
        crop=crop, project=project, season=season, planting_date=date(2026, 11, 1),
        cultivation_type='direct_sowing',
    )

    response = client.patch(
        f'/openfarmplanner/api/planting-plans/{plan.id}/',
        data={'planting_date': None, 'actual_sowing_date': '2026-11-01'}, format='json',
    )

    assert response.status_code == 200, response.content
    plan.refresh_from_db()
    assert plan.planting_date is None


@pytest.mark.django_db
def test_planting_plan_update_rejects_moving_planting_date_outside_season():
    client, project, crop, season = _season_boundary_fixture('season-update-oob')
    plan = PlantingPlan.objects.create(
        crop=crop, project=project, season=season, planting_date=date(2025, 10, 1),
    )

    response = client.patch(
        f'/openfarmplanner/api/planting-plans/{plan.id}/',
        data={'planting_date': '2026-11-01'},
    )

    assert response.status_code == 400, response.content
    plan.refresh_from_db()
    assert plan.planting_date == date(2025, 10, 1)


def _inheritance_fixture(slug: str) -> tuple[APIClient, Project, Crop, Bed]:
    """A project with a general Kultur, a Sorte that overrides nothing, and a bed."""
    user = User.objects.create_user(
        username=f'{slug}-user',
        email=f'{slug}@example.com',
        password='testpass',
        is_active=True,
    )
    project = Project.objects.create(name=f'{slug} Project', slug=f'{slug}-project')
    ProjectMembership.objects.create(user=user, project=project, role='admin')

    location = Location.objects.create(name='Hof', project=project)
    field = Field.objects.create(name='Nordfeld', location=location, project=project)
    bed = Bed.objects.create(name='Beet A', field=field, project=project)

    species = CropSpecies.objects.create(name=f'Species {slug}')
    Crop.objects.create(
        name='Karotte',
        variety='',
        crop_species=species,
        growth_duration_days=70,
        harvest_duration_days=21,
        propagation_duration_days=14,
        row_spacing_m=0.25,
        distance_within_row_m=0.05,
        cultivation_type='pre_cultivation',
        cultivation_types=['pre_cultivation'],
        project=project,
    )
    sorte = Crop.objects.create(
        name='Karotte',
        variety='Nantaise',
        crop_species=species,
        project=project,
    )

    client = APIClient()
    client.force_authenticate(user=user)
    client.defaults['HTTP_X_PROJECT_ID'] = str(project.id)
    return client, project, sorte, bed


@pytest.mark.django_db
def test_plan_for_a_sorte_uses_the_general_kultur_timing():
    """A Sorte with no own durations still gets computed harvest dates."""
    client, project, sorte, bed = _inheritance_fixture('inherit-timing')

    plan = PlantingPlan.objects.create(
        crop=sorte, bed=bed, planting_date=date(2026, 4, 1), project=project,
    )

    assert plan.harvest_date == date(2026, 4, 1) + timedelta(days=70)
    assert plan.harvest_end_date == plan.harvest_date + timedelta(days=21)


@pytest.mark.django_db
def test_plan_list_serves_inherited_timing_and_cultivation_metadata():
    client, project, sorte, bed = _inheritance_fixture('inherit-serializer')
    PlantingPlan.objects.create(
        crop=sorte, bed=bed, planting_date=date(2026, 4, 1),
        area_usage_sqm=10, project=project,
    )

    response = client.get('/openfarmplanner/api/planting-plans/')
    assert response.status_code == 200, response.content
    row = response.json()['results'][0]

    assert row['harvest_date'] == '2026-06-10'
    assert row['harvest_end_date'] == '2026-07-01'
    assert row['crop_propagation_duration_days'] == 14
    assert row['crop_cultivation_type'] == 'pre_cultivation'
    assert row['crop_cultivation_types'] == ['pre_cultivation']
    # 25 cm row spacing x 5 cm within the row -> 10000/125 = 80 plants/m², over 10 m².
    assert row['plants_count'] == 800


@pytest.mark.django_db
def test_plan_list_derives_missing_stored_harvest_dates_from_inherited_timing():
    client, project, sorte, bed = _inheritance_fixture('inherit-derived-snapshot')
    plan = PlantingPlan.objects.create(
        crop=sorte,
        bed=bed,
        planting_date=date(2026, 4, 1),
        project=project,
    )
    PlantingPlan.objects.filter(pk=plan.pk).update(harvest_date=None, harvest_end_date=None)

    response = client.get('/openfarmplanner/api/planting-plans/')

    assert response.status_code == 200, response.content
    row = response.json()['results'][0]
    assert row['harvest_date'] == '2026-06-10'
    assert row['harvest_end_date'] == '2026-07-01'


@pytest.mark.django_db
def test_plan_list_keeps_harvest_dates_null_when_effective_timing_is_missing():
    client, project, sorte, bed = _inheritance_fixture('inherit-missing-effective')
    general = Crop.objects.get(project=project, crop_species=sorte.crop_species, variety='')
    general.harvest_duration_days = None
    general.save(update_fields=['harvest_duration_days'])
    plan = PlantingPlan.objects.create(
        crop=sorte,
        bed=bed,
        planting_date=date(2026, 4, 1),
        project=project,
    )
    PlantingPlan.objects.filter(pk=plan.pk).update(harvest_end_date=date(2026, 7, 1))

    response = client.get('/openfarmplanner/api/planting-plans/')

    assert response.status_code == 200, response.content
    row = response.json()['results'][0]
    assert row['harvest_date'] == '2026-06-10'
    assert row['harvest_end_date'] is None


@pytest.mark.django_db
def test_plan_list_preserves_stored_harvest_dates_over_derived_values():
    client, project, sorte, bed = _inheritance_fixture('inherit-stored-wins')
    plan = PlantingPlan.objects.create(
        crop=sorte,
        bed=bed,
        planting_date=date(2026, 4, 1),
        project=project,
    )
    PlantingPlan.objects.filter(pk=plan.pk).update(
        harvest_date=date(2026, 6, 15),
        harvest_end_date=date(2026, 7, 10),
    )

    response = client.get('/openfarmplanner/api/planting-plans/')

    assert response.status_code == 200, response.content
    row = response.json()['results'][0]
    assert row['harvest_date'] == '2026-06-15'
    assert row['harvest_end_date'] == '2026-07-10'


@pytest.mark.django_db
def test_an_own_sorte_value_still_wins_over_the_general_kultur():
    client, project, sorte, bed = _inheritance_fixture('inherit-override')
    sorte.harvest_duration_days = 3
    sorte.save(update_fields=['harvest_duration_days'])

    plan = PlantingPlan.objects.create(
        crop=sorte, bed=bed, planting_date=date(2026, 4, 1), project=project,
    )

    assert plan.harvest_end_date == plan.harvest_date + timedelta(days=3)


@pytest.mark.django_db
def test_stored_harvest_dates_stay_a_snapshot_until_the_plan_is_saved_again():
    """Making a value resolvable must not silently rewrite existing plans."""
    client, project, sorte, bed = _inheritance_fixture('inherit-snapshot')
    free_text = Crop.objects.create(
        name='Freitext', variety='Sorte', project=project,
    )
    plan = PlantingPlan.objects.create(
        crop=free_text, bed=bed, planting_date=date(2026, 4, 1), project=project,
    )
    assert plan.harvest_date is None

    plan.crop = sorte
    plan.save()
    plan.refresh_from_db()
    assert plan.harvest_date == date(2026, 4, 1) + timedelta(days=70)


@pytest.mark.django_db
def test_explicit_rows_count_their_planned_plants_beside_an_area_estimate():
    """Explicit rows (#961) decide their plan's count; an area-only plan keeps its estimate."""
    client, project, sorte, bed = _inheritance_fixture('explicit-rows')
    area_plan = PlantingPlan.objects.create(
        crop=sorte, bed=bed, planting_date=date(2026, 4, 1), area_usage_sqm=10, project=project,
    )
    row_plan = PlantingPlan.objects.create(
        crop=sorte, bed=bed, planting_date=date(2026, 7, 1), area_usage_sqm=4, project=project,
        row_count=3, row_length_m=5,
    )
    spaced = PlantingPlan.objects.create(
        crop=sorte, bed=bed, planting_date=date(2026, 8, 1), area_usage_sqm=4, project=project,
        row_count=3, row_length_m=5, in_row_spacing_m='0.3',
    )
    incomplete = PlantingPlan.objects.create(
        crop=sorte, bed=bed, planting_date=date(2026, 9, 1), area_usage_sqm=4, project=project,
        row_count=2,
    )

    listed = client.get('/openfarmplanner/api/planting-plans/').json()['results']
    rows = {item['id']: item for item in listed}

    assert rows[area_plan.id]['plants_count'] == 800
    assert rows[area_plan.id]['plant_count_method'] == 'area'
    assert rows[area_plan.id]['planned_row_metres'] is None
    # 5 m at the inherited 5 cm in-row spacing -> 100 plants per row, three rows.
    assert rows[row_plan.id]['plants_count'] == 300
    assert rows[row_plan.id]['plant_count_method'] == 'rows'
    assert rows[row_plan.id]['planned_row_metres'] == 15.0
    # A plan-local spacing wins; whole plants only: floor(5 / 0.3) = 16 per row.
    assert rows[spaced.id]['plants_count'] == 48
    # Missing row length: no guessed count.
    assert rows[incomplete.id]['plants_count'] is None


@pytest.mark.django_db
def test_plan_details_suggest_the_crop_spacings_and_preview_the_area_estimate():
    """The row editor (#961) suggests inherited spacings and previews going back to the area."""
    client, project, sorte, bed = _inheritance_fixture('explicit-rows-details')
    plan = PlantingPlan.objects.create(
        crop=sorte, bed=bed, planting_date=date(2026, 7, 1), area_usage_sqm=4, project=project,
        row_count=3, row_length_m=5, in_row_spacing_m='0.3',
    )

    details = client.get(f'/openfarmplanner/api/planting-plans/{plan.id}/').json()

    # The Sorte overrides nothing: both spacings come from its general Kultur.
    assert details['crop_row_spacing_m'] == 0.25
    assert details['crop_in_row_spacing_m'] == 0.05
    assert details['in_row_spacing_m'] == '0.300'
    assert details['plants_count'] == 48
    # 4 m² at 80 plants per m², the count the plan has once its rows are removed.
    assert details['area_estimate_plants_count'] == 320


@pytest.mark.django_db
def test_plan_details_use_recorded_bed_sides_at_the_planting_date():
    client, project, crop, bed = _inheritance_fixture('explicit-rows-dated-bed')
    version = GrowingAreaGeometryVersion.objects.get(bed=bed)
    version.effective_from = date(2026, 1, 1)
    version.length_m, version.width_m = 10, 1.88
    version.save(update_fields=['effective_from', 'length_m', 'width_m'])
    GrowingAreaGeometryVersion.objects.create(
        project=project, bed=bed, parent_field=bed.field, effective_from=date(2027, 1, 1),
        length_m=1.2, width_m=3, origin=GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE,
    )

    for day, sides in (
        (date(2025, 5, 1), None),
        (date(2026, 5, 1), {'length_m': 10, 'width_m': 1.88}),
        (date(2027, 5, 1), {'length_m': 1.2, 'width_m': 3}),
    ):
        plan = PlantingPlan.objects.create(project=project, bed=bed, crop=crop, planting_date=day)
        response = client.get(f'/openfarmplanner/api/planting-plans/{plan.pk}/')
        assert response.status_code == 200
        assert response.json()['bed_dimensions'] == sides


@pytest.mark.django_db
def test_plan_list_carries_the_recorded_bed_width_at_the_planting_date():
    """Bed metres (#2362) divide by the width observed on the plan date, never today's."""
    client, project, crop, bed = _inheritance_fixture('bed-metres-dated-width')
    version = GrowingAreaGeometryVersion.objects.get(bed=bed)
    version.effective_from = date(2026, 1, 1)
    version.length_m, version.width_m = 10, 0.8
    version.save(update_fields=['effective_from', 'length_m', 'width_m'])
    GrowingAreaGeometryVersion.objects.create(
        project=project, bed=bed, parent_field=bed.field, effective_from=date(2027, 1, 1),
        length_m=10, width_m=1.2, origin=GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE,
    )
    unmeasured = Bed.objects.create(project=project, field=bed.field, name='Ohne Breite')
    GrowingAreaGeometryVersion.objects.filter(bed=unmeasured).update(width_m=None, length_m=None)
    def plan(area: Bed | None, day: date) -> PlantingPlan:
        return PlantingPlan.objects.create(project=project, bed=area, crop=crop, planting_date=day)

    plans = {
        'before': plan(bed, date(2025, 5, 1)),
        'first': plan(bed, date(2026, 5, 1)),
        'widened': plan(bed, date(2027, 5, 1)),
        'unmeasured': plan(unmeasured, date(2026, 5, 1)),
        'no bed': plan(None, date(2026, 5, 1)),
    }

    response = client.get('/openfarmplanner/api/planting-plans/')

    assert response.status_code == 200
    widths = {row['id']: row['bed_width_m'] for row in response.json()['results']}
    assert {name: widths[plan.pk] for name, plan in plans.items()} == {
        'before': None, 'first': 0.8, 'widened': 1.2, 'unmeasured': None, 'no bed': None,
    }
    # The bed list carries the same history, for a plan date that is not saved yet.
    geometry = client.get(f'/openfarmplanner/api/beds/{bed.pk}/').json()['geometry']
    assert geometry['width_history'] == [
        {'effective_from': '2026-01-01', 'width_m': 0.8},
        {'effective_from': '2027-01-01', 'width_m': 1.2},
    ]


@pytest.mark.django_db
def test_explicit_rows_are_validated_and_cleared_together():
    client, project, sorte, bed = _inheritance_fixture('explicit-rows-validation')
    plan = PlantingPlan.objects.create(
        crop=sorte, bed=bed, planting_date=date(2026, 4, 1), area_usage_sqm=10, project=project,
    )
    url = f'/openfarmplanner/api/planting-plans/{plan.id}/'

    orphan = client.patch(url, {'row_length_m': '5'}, format='json')
    assert orphan.status_code == 400
    assert 'row_length_m' in orphan.json()
    assert client.patch(url, {'row_count': 0}, format='json').status_code == 400

    saved = client.patch(
        url, {'row_count': 3, 'row_length_m': '5', 'row_spacing_m': '0.3'}, format='json',
    )
    assert saved.status_code == 200, saved.content
    assert saved.json()['plants_count'] == 300
    plan.refresh_from_db()
    assert (plan.row_count, plan.area_usage_sqm) == (3, 10)

    cleared = client.patch(url, {'row_count': None}, format='json')
    assert cleared.status_code == 200, cleared.content
    plan.refresh_from_db()
    assert (plan.row_count, plan.row_length_m, plan.row_spacing_m) == (None, None, None)
    assert cleared.json()['plants_count'] == 800


def _measured_bed(bed: Bed, width: str = '1.2', length: str = '3') -> Bed:
    """Give the bed its measured dimensions."""
    bed.width_m, bed.length_m = Decimal(width), Decimal(length)
    bed.save(update_fields=['width_m', 'length_m'])
    return bed


@pytest.fixture
def in_season_2026(monkeypatch: pytest.MonkeyPatch) -> None:
    """Pin today to 2026: Graphic places no plans in a season that has ended."""
    monkeypatch.setattr(timezone, 'localdate', lambda *args: date(2026, 5, 15))


def _with_season(client: APIClient, project: Project) -> None:
    season = Season.objects.create(
        project=project, start_date=date(2026, 1, 1), end_date=date(2026, 12, 31),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.id)


@pytest.mark.django_db
def test_generated_rows_fill_a_drawn_layout_and_count_through_the_explicit_rows():
    """A drawn row layout (#1582) stores whole rows that #961's count reads unchanged."""
    client, project, sorte, bed = _inheritance_fixture('layout-rows')
    _with_season(client, project)
    _measured_bed(bed)
    created = client.post('/openfarmplanner/api/planting-plans/', {
        'crop': sorte.id, 'bed': bed.id, 'planting_date': '2026-04-01',
        'layout': {'kind': 'rows', 'x_m': 0, 'y_m': 0, 'width_m': 1.2, 'length_m': 3},
    }, format='json')
    assert created.status_code == 201, created.content
    data = created.json()
    # Inherited 5 cm in the row and 25 cm between rows: 4 rows of 60 plants, along the length.
    assert data['layout'] == {
        'kind': 'rows', 'x_m': '0.00', 'y_m': '0.00', 'width_m': '1.20', 'length_m': '3.00',
        'direction': 'along_length', 'margin_m': None,
    }
    assert (data['row_count'], data['row_length_m'], data['plants_count']) == (4, '3.000', 240)
    assert (data['plant_count_method'], data['planned_row_metres'], data['area_usage_sqm']) == (
        'rows', 12.0, '3.60',
    )

    plan_url = f"/openfarmplanner/api/planting-plans/{data['id']}/"
    across_width = {**data['layout'], 'direction': 'across_width'}
    across = client.patch(plan_url, {'layout': across_width}, format='json')
    assert across.status_code == 200, across.content
    assert (across.json()['row_count'], across.json()['plants_count']) == (12, 288)
    # A changed spacing regenerates the rows inside the same area.
    respaced = client.patch(plan_url, {'in_row_spacing_m': '0.1'}, format='json')
    assert respaced.status_code == 200, respaced.content
    assert (respaced.json()['row_count'], respaced.json()['plants_count']) == (12, 144)

    # Removing the placement keeps the numeric rows and their count.
    unplaced = client.patch(plan_url, {'layout': None}, format='json')
    assert unplaced.status_code == 200, unplaced.content
    assert unplaced.json()['layout'] is None
    assert (unplaced.json()['row_count'], unplaced.json()['plants_count']) == (12, 144)
    plan = PlantingPlan.objects.get(pk=data['id'])
    assert plan.layout == {}


@pytest.mark.django_db
def test_a_generated_tomato_block_recounts_whole_plants_when_resized():
    """Owner's regression: 1.2 × 1.2 m at 0.6 m, 0.3 m margins holds 4; 0.9 × 0.9 m holds 1."""
    client, project, sorte, bed = _inheritance_fixture('layout-tomato')
    _with_season(client, project)
    _measured_bed(bed, '1.2', '3')
    block = {'kind': 'rows', 'x_m': 0, 'y_m': 0, 'width_m': 1.2, 'length_m': 1.2, 'margin_m': 0.3}
    created = client.post('/openfarmplanner/api/planting-plans/', {
        'crop': sorte.id, 'bed': bed.id, 'planting_date': '2026-05-01',
        'in_row_spacing_m': '0.6', 'row_spacing_m': '0.6', 'layout': block,
    }, format='json')
    assert created.status_code == 201, created.content
    assert created.json()['plants_count'] == 4
    smaller = client.patch(
        f"/openfarmplanner/api/planting-plans/{created.json()['id']}/",
        {'layout': {**block, 'width_m': 0.9, 'length_m': 0.9}}, format='json',
    )
    assert smaller.status_code == 200, smaller.content
    assert (smaller.json()['plants_count'], smaller.json()['area_usage_sqm']) == (1, '0.81')


@pytest.mark.django_db
def test_a_placed_area_keeps_the_area_estimate_of_its_footprint():
    client, project, sorte, bed = _inheritance_fixture('layout-area')
    _measured_bed(bed)
    plan = PlantingPlan.objects.create(
        crop=sorte, bed=bed, planting_date=date(2026, 4, 1), area_usage_sqm=10, project=project,
    )
    placed = client.patch(f'/openfarmplanner/api/planting-plans/{plan.id}/', {
        'layout': {
            'kind': 'area', 'x_m': 0.2, 'y_m': 1, 'width_m': 1, 'length_m': 1.5, 'margin_m': 0.1,
        },
    }, format='json')
    assert placed.status_code == 200, placed.content
    data = placed.json()
    assert data['layout'] == {
        'kind': 'area', 'x_m': '0.20', 'y_m': '1.00', 'width_m': '1.00', 'length_m': '1.50',
    }
    # 1.5 m² at 80 plants per m²; still an estimate, no rows invented.
    assert (data['area_usage_sqm'], data['plants_count'], data['plant_count_method']) == (
        '1.50', 120, 'area',
    )
    assert data['row_count'] is None
    url = f'/openfarmplanner/api/planting-plans/{plan.id}/'
    for allocation in (
        {'area_usage_sqm': 5}, {'area_input_unit': 'PLANTS', 'area_input_value': 400},
    ):
        edited = client.patch(url, allocation, format='json')
        assert edited.status_code == 400, edited.content
        assert edited.json()['code'] == 'layout_area_follows_layout'
    plan.refresh_from_db()
    assert plan.area_usage_sqm == Decimal('1.50')


@pytest.mark.django_db
@pytest.mark.parametrize('parent_field', ['parcel', 'site'])
def test_direct_crop_layout_persists_rows_and_checks_footprint_changes(parent_field):
    client, project, crop, bed = _inheritance_fixture(f'direct-layout-{parent_field}')
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    parcel = bed.field
    parcel.width_m, parcel.length_m = 12, 20
    parcel.save()
    site = parcel.location
    site.width_m, site.length_m = 30, 30
    site.save()
    _measured_bed(bed, '2', '4')
    scene = {
        'location': site.pk, 'origin_x': 0, 'origin_y': 0,
        'footprints': [
            {'kind': 'field', 'id': parcel.pk, 'x': 0, 'y': 0, 'width': 12, 'height': 20},
            {'kind': 'bed', 'id': bed.pk, 'x': 1, 'y': 1, 'width': 2, 'height': 4},
        ],
    }
    parent = parcel if parent_field == 'parcel' else site
    x = 4 if parent_field == 'parcel' else 15
    layout = {'kind': 'rows', 'x_m': x, 'y_m': 2, 'width_m': 1.2, 'length_m': 3}
    payload = {
        'crop': crop.pk, parent_field: parent.pk, 'placement_mode': 'area',
        'planting_date': today.isoformat(), 'layout': layout,
    }
    root = '/openfarmplanner/api/planting-plans/'
    assert client.post(root, payload, format='json').json()['code'] == 'layout_scene_required'
    blocked = client.post(root, {
        **payload, 'graphic_scene': scene, 'layout': {**layout, 'x_m': 1},
    }, format='json')
    assert blocked.status_code == 400
    assert blocked.json()['code'] == 'layout_crosses_child_area'

    created = client.post(root, {**payload, 'graphic_scene': scene}, format='json')
    assert created.status_code == 201, created.content
    data = created.json()
    assert (data['row_count'], data['plants_count'], data['layout_location_id']) == (
        4,
        240,
        site.pk,
    )
    assert data['placement_mode'] == 'area' and data['individual_positions'] == []
    assert data['bed'] is None
    duplicate = client.post(root, {**payload, 'graphic_scene': scene}, format='json')
    assert duplicate.status_code == 400
    assert duplicate.json()['code'] == 'layout_overlapping_footprint'

    url = f"{root}{data['id']}/"
    resize = {
        'layout': {**layout, 'length_m': 4}, 'graphic_scene': scene,
        'expected_updated_at': data['updated_at'],
    }
    preview = client.post(f'{url}layout-placement/', resize, format='json')
    assert preview.status_code == 200, preview.content
    assert preview.json()['after']['plants'] == 320
    saved = client.post(f'{url}layout-placement/', {
        **resize, 'confirmed_allocation': preview.json()['after'],
    }, format='json')
    assert saved.status_code == 200, saved.content
    undo = client.post(
        f"/openfarmplanner/api/history/batch/{saved.json()['undo_batch_id']}/revert/"
    )
    assert undo.status_code == 200, undo.content
    assert client.get(url).json()['plants_count'] == 240
    redo = client.post(f"/openfarmplanner/api/history/batch/{undo.json()['batch_id']}/revert/")
    assert redo.status_code == 200, redo.content
    assert client.get(url).json()['plants_count'] == 320
    assert PlantingPlan.objects.get(pk=data['id']).individual_positions == []
    current = client.get(url).json()
    move = client.post(f'{root}layout-move/', {
        parent_field: parent.pk, 'graphic_scene': scene, 'dx_m': '0.5', 'dy_m': '1',
        'members': [{'id': data['id'], 'updated_at': current['updated_at']}],
    }, format='json')
    assert move.status_code == 200, move.content
    assert move.json()['members'][0]['layout']['x_m'] == x + .5
    undone = client.post(f"/openfarmplanner/api/history/batch/{move.json()['batch_id']}/revert/")
    assert undone.status_code == 200, undone.content
    assert float(client.get(url).json()['layout']['x_m']) == x
    current = client.get(url).json()
    removal = {'layout': None, 'expected_updated_at': current['updated_at'], 'graphic_scene': scene}
    stale_scene = {
        **scene,
        'footprints': [{**scene['footprints'][0], 'width': 11}, scene['footprints'][1]],
    }
    rejected = client.post(
        f'{url}layout-placement/', {**removal, 'graphic_scene': stale_scene}, format='json'
    )
    assert rejected.status_code == 409 and rejected.json()['code'] == 'layout_scene_changed'
    assert client.get(url).json()['layout'] == current['layout']
    preview = client.post(f'{url}layout-placement/', removal, format='json')
    assert preview.status_code == 200, preview.content
    removed = client.post(f'{url}layout-placement/', {
        **removal, 'confirmed_allocation': preview.json()['after'],
    }, format='json')
    assert removed.status_code == 200 and removed.json()['layout'] is None, removed.content
    restored = client.post(
        f"/openfarmplanner/api/history/batch/{removed.json()['undo_batch_id']}/revert/"
    )
    assert restored.status_code == 200, restored.content
    assert client.get(url).json()['layout'] == current['layout']

    # Saving the planting pins the existing automatic placement. The ordinary
    # duplicate/create calls can then choose a free position in the same frame.
    if parent_field == 'site':
        assert parcel.layout.x == 0
        site.refresh_from_db()
        assert (site.boundary_x, site.boundary_y) == (0, 0)
        copied = client.post(f'/openfarmplanner/api/fields/{parcel.pk}/duplicate/', {
            'name': 'Copied parcel', 'copy_beds': True,
        }, format='json')
        assert copied.status_code == 201, copied.content
        field = Field.objects.get(pk=copied.json()['field']['id'])
        assert field.layout.x / 18 >= x + layout['width_m']
        assert field.layout.x / 18 + field.width_m <= site.width_m
    else:
        original_bed_position = bed.layout.x
        created_bed = client.post('/openfarmplanner/api/beds/', {
            'field': parcel.pk, 'name': 'New bed', 'width_m': 2, 'length_m': 4,
        }, format='json')
        assert created_bed.status_code == 201, created_bed.content
        new_bed = Bed.objects.get(pk=created_bed.json()['id'])
        assert new_bed.layout.x > original_bed_position
        assert bed.layout.x == original_bed_position


@pytest.mark.django_db
def test_diagonal_row_conversion_preserves_plan_tasks_and_stem_ids():
    client, project, crop, bed = _inheritance_fixture('layout-diagonal-conversion')
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180)
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    _measured_bed(bed, '3', '5')
    root = '/openfarmplanner/api/planting-plans/'
    layout = {
        'kind': 'rows', 'angle_deg': '30.00', 'x_m': .3, 'y_m': .4, 'width_m': .4, 'length_m': 3,
        'margin_width_m': .18, 'margin_length_m': .3, 'procedural': True,
    }
    created = client.post(root, {
        'crop': crop.pk, 'bed': bed.pk, 'planting_date': today.isoformat(), 'layout': layout,
        'notes': 'Keep the same plan', 'in_row_spacing_m': .25, 'row_spacing_m': .4,
        'cultivation_type': 'direct_sowing',
    }, format='json')
    assert created.status_code == 201, created.content
    initial = created.json()
    assert initial['row_count'] == 1
    assert initial['plants_count'] == 10 and initial['individual_positions'] == []
    plan = PlantingPlan.objects.get(pk=initial['id'])
    task_ids = list(plan.tasks.order_by('pk').values_list('pk', flat=True))
    assert task_ids
    conversion_url = f'{root}{plan.pk}/layout-conversion/'
    payload = {'expected_updated_at': initial['updated_at']}
    preview = client.post(conversion_url, payload, format='json')
    assert preview.status_code == 200, preview.content
    assert preview.json()['plants'] == 10 and preview.json()['area_sqm'] == 1.2
    assert client.get(f'{root}{plan.pk}/').json()['individual_positions'] == []

    receipt = client.post(conversion_url, {
        **payload, 'confirmation_token': preview.json()['confirmation_token'],
    }, format='json')
    assert receipt.status_code == 200, receipt.content
    individual = receipt.json()['plan']
    assert individual['id'] == plan.pk and individual['notes'] == initial['notes']
    assert individual['crop'] == crop.pk and individual['bed'] == bed.pk
    assert individual['placement_mode'] == 'individual_bed' and individual['layout'] is None
    stems = individual['individual_positions']
    assert len({stem['id'] for stem in stems}) == 10
    assert stems[-1]['x_m'] > stems[0]['x_m'] and stems[-1]['y_m'] > stems[0]['y_m']
    assert list(plan.tasks.order_by('pk').values_list('pk', flat=True)) == task_ids
    undo = client.post(
        f"/openfarmplanner/api/history/batch/{receipt.json()['undo_batch_id']}/revert/"
    )
    assert undo.status_code == 200, undo.content
    restored = client.get(f'{root}{plan.pk}/').json()
    assert restored['layout'] == initial['layout'] and restored['individual_positions'] == []
    redo = client.post(f"/openfarmplanner/api/history/batch/{undo.json()['batch_id']}/revert/")
    assert redo.status_code == 200, redo.content
    assert client.get(f'{root}{plan.pk}/').json()['individual_positions'] == stems
    undo_again = client.post(
        f"/openfarmplanner/api/history/batch/{redo.json()['batch_id']}/revert/"
    )
    assert undo_again.status_code == 200, undo_again.content

    planned = client.get(f'{root}{plan.pk}/').json()
    plan.tasks.filter(pk=task_ids[0]).update(status='completed')
    blocked = client.post(
        conversion_url, {'expected_updated_at': planned['updated_at']}, format='json'
    )
    assert blocked.status_code == 409 and blocked.json()['code'] == 'layout_conversion_protected'


@pytest.mark.django_db
def test_checked_spacing_turns_a_procedural_area_into_rows_and_can_be_undone():
    client, project, crop, bed = _inheritance_fixture('layout-area-spacing')
    today = timezone.localdate()
    season = Season.objects.create(project=project, start_date=today,
                                   end_date=today + timedelta(days=180))
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    _measured_bed(bed, '3', '5')
    root = '/openfarmplanner/api/planting-plans/'
    area = {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 3, 'length_m': 5,
            'procedural': True, 'plant_diameter_m': .4}
    created = client.post(root, {
        'crop': crop.pk, 'bed': bed.pk, 'planting_date': today.isoformat(),
        'cultivation_type': 'direct_sowing', 'layout': area,
    }, format='json')
    assert created.status_code == 201, created.content
    before = created.json()
    url = f"{root}{before['id']}/"
    proposal = {
        'expected_updated_at': before['updated_at'], 'in_row_spacing_m': .5, 'row_spacing_m': .5,
        'layout': {**area, 'kind': 'rows', 'direction': 'along_length'},
    }
    rejected = client.post(f'{url}layout-placement/', {
        **proposal, 'layout': {**proposal['layout'], 'procedural': False},
    }, format='json')
    assert rejected.status_code == 400
    preview = client.post(f'{url}layout-placement/', proposal, format='json')
    assert preview.status_code == 200, preview.content
    assert preview.json()['after']['plants'] == 60
    assert client.get(url).json()['layout'] == before['layout']
    saved = client.post(f'{url}layout-placement/', {
        **proposal, 'confirmed_allocation': preview.json()['after'],
        'confirmation_token': preview.json()['confirmation_token'],
    }, format='json')
    assert saved.status_code == 200, saved.content
    after = client.get(url).json()
    assert after['layout']['kind'] == 'rows' and after['plants_count'] == 60
    assert after['individual_positions'] == []
    batch = saved.json()['undo_batch_id']
    undo = client.post(f'/openfarmplanner/api/history/batch/{batch}/revert/')
    assert undo.status_code == 200, undo.content
    restored = client.get(url).json()
    assert restored['layout'] == before['layout']
    assert restored['row_count'] is None and restored['in_row_spacing_m'] is None
    redo = client.post(f"/openfarmplanner/api/history/batch/{undo.json()['batch_id']}/revert/")
    assert redo.status_code == 200, redo.content
    assert client.get(url).json()['layout'] == after['layout']


@pytest.mark.django_db
def test_capped_row_layout_converts_only_the_previewed_centres():
    client, project, crop, bed = _inheritance_fixture('layout-capped-conversion')
    today = timezone.localdate()
    season = Season.objects.create(project=project, start_date=today,
                                   end_date=today + timedelta(days=180))
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    _measured_bed(bed, '3', '5')
    root = '/openfarmplanner/api/planting-plans/'
    created = client.post(root, {
        'crop': crop.pk, 'bed': bed.pk, 'planting_date': today.isoformat(),
        'cultivation_type': 'direct_sowing', 'in_row_spacing_m': .5, 'row_spacing_m': .5,
        'layout': {'kind': 'rows', 'x_m': 0, 'y_m': 0, 'width_m': 3, 'length_m': 5,
                   'procedural': True, 'plant_limit': 13, 'plant_diameter_m': .4},
    }, format='json')
    assert created.status_code == 201, created.content
    before = created.json()
    assert before['row_count'] == 2
    assert before['plants_count'] == 13
    assert before['planned_row_metres'] == 6.5
    conversion_url = f"{root}{before['id']}/layout-conversion/"
    checked = {'expected_updated_at': before['updated_at']}
    preview = client.post(conversion_url, checked, format='json')
    assert preview.status_code == 200 and preview.json()['plants'] == 13
    confirmed = client.post(conversion_url, {
        **checked, 'confirmation_token': preview.json()['confirmation_token'],
    }, format='json')
    assert confirmed.status_code == 200, confirmed.content
    after = confirmed.json()['plan']
    assert after['plants_count'] == 13 and float(after['estimated_canopy_diameter_m']) == .4
    centres = {(stem['x_m'], stem['y_m']) for stem in after['individual_positions']}
    assert centres == ({(1.25, .25 + .5 * i) for i in range(10)}
                       | {(1.75, .25 + .5 * i) for i in range(3)})


@pytest.mark.django_db
def test_new_procedural_layout_undo_and_redo_preserve_plan_identity():
    client, project, crop, bed = _inheritance_fixture('new-layout-history')
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180)
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    _measured_bed(bed, '3', '5')
    root = '/openfarmplanner/api/planting-plans/'
    created = client.post(
        root,
        {
            'crop': crop.pk,
            'bed': bed.pk,
            'planting_date': today.isoformat(),
            'cultivation_type': 'direct_sowing',
            'layout': {
                'kind': 'rows',
                'procedural': True,
                'x_m': 0,
                'y_m': 0,
                'width_m': 1,
                'length_m': 2,
            },
        },
        format='json',
    )
    assert created.status_code == 201, created.content
    data = created.json()
    plan_id = data['id']
    original_tasks = Task.objects.filter(planting_plan_id=plan_id).count()
    assert original_tasks > 0
    undo = client.post(f"/openfarmplanner/api/history/batch/{data['undo_batch_id']}/revert/")
    assert undo.status_code == 200, undo.content
    assert not PlantingPlan.objects.filter(pk=plan_id).exists()
    assert not Task.objects.filter(source_key__startswith=f'plan:{plan_id}:').exists()
    redo = client.post(f"/openfarmplanner/api/history/batch/{undo.json()['batch_id']}/revert/")
    assert redo.status_code == 200, redo.content
    restored = client.get(f'{root}{plan_id}/').json()
    assert restored['layout'] == data['layout'] and restored['plants_count'] == data['plants_count']
    assert Task.objects.filter(planting_plan_id=plan_id).count() == original_tasks


def _multi_part_fixture(slug: str):
    """A measured 3 × 5 m bed and a layout of two single rows and one area (#2299)."""
    client, project, crop, bed = _inheritance_fixture(slug)
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180)
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    _measured_bed(bed, '3', '5')
    parts = [
        {'kind': 'rows', 'angle_deg': 0, 'x_m': .2, 'y_m': 0, 'width_m': .25, 'length_m': 2},
        {'kind': 'rows', 'angle_deg': 0, 'x_m': .8, 'y_m': 0, 'width_m': .25, 'length_m': 1},
        {'kind': 'rows', 'direction': 'along_length', 'x_m': 1.5, 'y_m': 0, 'width_m': 1,
         'length_m': 1},
    ]
    layout = {'kind': 'rows', 'procedural': True, 'x_m': .2, 'y_m': 0, 'width_m': 2.3,
              'length_m': 2, 'parts': parts}
    payload = {
        'crop': crop.pk, 'bed': bed.pk, 'planting_date': today.isoformat(),
        'cultivation_type': 'direct_sowing', 'in_row_spacing_m': .25, 'row_spacing_m': .25,
    }
    return client, bed, payload, layout


@pytest.mark.django_db
def test_multi_part_layout_is_one_plan_with_exact_totals_and_one_creation_step():
    client, bed, payload, layout = _multi_part_fixture('multi-part-create')
    root = '/openfarmplanner/api/planting-plans/'
    created = client.post(root, {**payload, 'layout': layout}, format='json')
    assert created.status_code == 201, created.content
    data = created.json()
    # 8 + 4 plants in the two rows and 4 × 4 in the area: rows at the longest row's
    # length, capped at the parts' exact plants.
    assert data['row_count'] == 6 and float(data['row_length_m']) == 2
    assert data['plants_count'] == 28 and data['planned_row_metres'] == 7
    assert float(data['area_usage_sqm']) == 1.75
    assert data['layout']['plant_limit'] == 28
    assert [float(part['x_m']) for part in data['layout']['parts']] == [.2, .8, 1.5]
    assert PlantingPlan.objects.filter(bed=bed).count() == 1
    plan_id = data['id']
    undo = client.post(f"/openfarmplanner/api/history/batch/{data['undo_batch_id']}/revert/")
    assert undo.status_code == 200, undo.content
    assert not PlantingPlan.objects.filter(pk=plan_id).exists()
    redo = client.post(f"/openfarmplanner/api/history/batch/{undo.json()['batch_id']}/revert/")
    assert redo.status_code == 200, redo.content
    restored = client.get(f'{root}{plan_id}/').json()
    assert restored['layout'] == data['layout'] and restored['plants_count'] == 28


def _grow_plan_by_a_row(client, plan: dict, row: dict) -> dict:
    """Adds a row to a saved plan through the checked placement, as Graphic does (#2670)."""
    url = f"/openfarmplanner/api/planting-plans/{plan['id']}/layout-placement/"
    layout = plan['layout']
    skipped = {'procedural', 'parts'}
    parts = layout.get('parts') or [layout]
    every = [*({k: v for k, v in part.items() if k not in skipped} for part in parts), row]
    left = min(float(part['x_m']) for part in every)
    top = min(float(part['y_m']) for part in every)
    right = max(float(part['x_m']) + float(part['width_m']) for part in every)
    bottom = max(float(part['y_m']) + float(part['length_m']) for part in every)
    grown = {
        'kind': 'rows', 'procedural': True, 'direction': 'along_length', 'x_m': left, 'y_m': top,
        'width_m': round(right - left, 3), 'length_m': round(bottom - top, 3), 'parts': every,
    }
    stamp = plan['updated_at']
    preview = client.post(url, {'layout': grown, 'expected_updated_at': stamp}, format='json')
    assert preview.status_code == 200, preview.content
    saved = client.post(url, {
        'layout': grown, 'expected_updated_at': stamp,
        'confirmed_allocation': preview.json()['after'],
    }, format='json')
    assert saved.status_code == 200, saved.content
    return saved.json()


@pytest.mark.django_db
@pytest.mark.parametrize('microsecond', [123456, 400])
def test_a_drawn_plan_grows_row_by_row_and_every_step_undoes_and_redoes_in_order(
    monkeypatch, microsecond,
):
    """Rows drawn one after another extend the saved plan; Undo removes the last row (#2670).

    Snapshots cut times to milliseconds: 400 µs is written as ".000Z", and as "Z" once restored.
    """
    now = timezone.now
    monkeypatch.setattr(timezone, 'now', lambda: now().replace(microsecond=microsecond))
    client, project, crop, bed = _inheritance_fixture('grow-by-rows')
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180))
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    _measured_bed(bed, '3', '5')
    root = '/openfarmplanner/api/planting-plans/'
    revert = '/openfarmplanner/api/history/batch/{}/revert/'
    first = {'kind': 'rows', 'angle_deg': 0, 'x_m': .2, 'y_m': 0, 'width_m': .25, 'length_m': 2}
    created = client.post(root, {
        'crop': crop.pk, 'bed': bed.pk, 'planting_date': today.isoformat(),
        'cultivation_type': 'direct_sowing', 'in_row_spacing_m': .25, 'row_spacing_m': .25,
        'layout': {'kind': 'rows', 'procedural': True, **first},
    }, format='json')
    assert created.status_code == 201, created.content
    one = created.json()
    tasks = Task.objects.filter(planting_plan_id=one['id']).count()
    assert tasks > 0
    two = _grow_plan_by_a_row(client, one, {
        'kind': 'rows', 'angle_deg': 0, 'x_m': .8, 'y_m': 0, 'width_m': .25, 'length_m': 1})
    three = _grow_plan_by_a_row(client, two, {
        'kind': 'rows', 'angle_deg': 0, 'x_m': 1.4, 'y_m': 0, 'width_m': .25, 'length_m': 1})
    assert [one['row_count'], two['row_count'], three['row_count']] == [1, 2, 3]
    assert len(three['layout']['parts']) == 3
    assert Task.objects.filter(planting_plan_id=one['id']).count() == tasks

    undone = []
    for step in (three, two, one):
        response = client.post(revert.format(step['undo_batch_id']))
        assert response.status_code == 200, response.content
        undone.append(response.json()['batch_id'])
    assert client.get(f"{root}{one['id']}/").status_code == 404
    assert not Task.objects.filter(source_key__startswith=f"plan:{one['id']}:").exists()

    for batch_id in reversed(undone):
        response = client.post(revert.format(batch_id))
        assert response.status_code == 200, response.content
    restored = client.get(f"{root}{one['id']}/").json()
    assert restored['layout'] == three['layout'] and restored['row_count'] == 3
    assert Task.objects.filter(planting_plan_id=one['id']).count() == tasks


@pytest.mark.django_db
def test_multi_part_layout_rejects_overlapping_parts_outside_parts_and_a_resized_box():
    client, _, payload, layout = _multi_part_fixture('multi-part-invalid')
    root = '/openfarmplanner/api/planting-plans/'
    parts = layout['parts']
    overlapping = {**layout, 'parts': [parts[0], {**parts[1], 'x_m': .3}]}
    response = client.post(root, {**payload, 'layout': overlapping}, format='json')
    assert response.status_code == 400 and response.json()['code'] == 'layout_parts_overlap'
    outside = {**layout, 'width_m': 2.9, 'parts': [*parts[:2], {**parts[2], 'x_m': 2.1}]}
    response = client.post(root, {**payload, 'layout': outside}, format='json')
    assert response.status_code == 400 and response.json()['code'] == 'layout_outside_bed'
    resized = {**layout, 'width_m': 3}
    response = client.post(root, {**payload, 'layout': resized}, format='json')
    assert response.status_code == 400 and response.json()['code'] == 'layout_parts_resized'
    single = {**layout, 'parts': parts[:1]}
    assert client.post(root, {**payload, 'layout': single}, format='json').status_code == 400


@pytest.mark.django_db
def test_other_plans_may_use_the_space_between_parts_but_not_a_part():
    client, _, payload, layout = _multi_part_fixture('multi-part-occupancy')
    root = '/openfarmplanner/api/planting-plans/'
    assert client.post(root, {**payload, 'layout': layout}, format='json').status_code == 201
    between = {'kind': 'rows', 'procedural': True, 'x_m': 1.1, 'y_m': 0, 'width_m': .35,
               'length_m': 1}
    assert client.post(root, {**payload, 'layout': between}, format='json').status_code == 201
    across = {**between, 'x_m': 1.5, 'y_m': .5}
    response = client.post(root, {**payload, 'layout': across}, format='json')
    assert response.status_code == 400
    assert response.json()['code'] == 'layout_overlapping_footprint'


@pytest.mark.django_db
def test_checked_placement_edits_one_part_and_moves_the_whole_layout_by_its_box():
    client, _, payload, layout = _multi_part_fixture('multi-part-placement')
    root = '/openfarmplanner/api/planting-plans/'
    created = client.post(root, {**payload, 'layout': layout}, format='json').json()
    url = f"{root}{created['id']}/layout-placement/"
    parts = created['layout']['parts']
    shorter = {**created['layout'], 'parts': [parts[0], {**parts[1], 'length_m': .5}, parts[2]]}
    preview = client.post(url, {'layout': shorter, 'expected_updated_at': created['updated_at']},
                          format='json')
    assert preview.status_code == 200, preview.content
    assert preview.json()['after']['plants'] == 26 and preview.json()['before']['plants'] == 28
    saved = client.post(url, {
        'layout': shorter, 'expected_updated_at': created['updated_at'],
        'confirmed_allocation': preview.json()['after'],
    }, format='json')
    assert saved.status_code == 200, saved.content
    edited = saved.json()
    assert edited['plants_count'] == 26 and float(edited['layout']['parts'][1]['length_m']) == .5
    assert float(edited['area_usage_sqm']) == 1.62  # 1.625, rounded half to even
    moved = {**edited['layout'], 'x_m': .4, 'y_m': 1}
    preview = client.post(url, {'layout': moved, 'expected_updated_at': edited['updated_at']},
                          format='json')
    assert preview.status_code == 200, preview.content
    saved = client.post(url, {
        'layout': moved, 'expected_updated_at': edited['updated_at'],
        'confirmed_allocation': preview.json()['after'],
    }, format='json')
    assert saved.status_code == 200, saved.content
    assert [
        (float(part['x_m']), float(part['y_m'])) for part in saved.json()['layout']['parts']
    ] == [
        (.4, 1), (1, 1), (1.7, 1),
    ]
    undo = client.post(
        f"/openfarmplanner/api/history/batch/{saved.json()['undo_batch_id']}/revert/"
    )
    assert undo.status_code == 200, undo.content
    assert client.get(f"{root}{created['id']}/").json()['layout'] == edited['layout']


@pytest.mark.django_db
def test_multi_part_layout_converts_every_part_to_individual_plants():
    client, _, payload, layout = _multi_part_fixture('multi-part-conversion')
    root = '/openfarmplanner/api/planting-plans/'
    created = client.post(root, {**payload, 'layout': layout}, format='json').json()
    url = f"{root}{created['id']}/layout-conversion/"
    preview = client.post(url, {'expected_updated_at': created['updated_at']}, format='json')
    assert preview.status_code == 200, preview.content
    assert preview.json()['plants'] == 28
    receipt = client.post(url, {
        'expected_updated_at': created['updated_at'],
        'confirmation_token': preview.json()['confirmation_token'],
    }, format='json')
    assert receipt.status_code == 200, receipt.content
    stems = receipt.json()['plan']['individual_positions']
    assert len(stems) == 28
    assert {stem["x_m"] for stem in stems} >= {.33, .93}


@pytest.mark.django_db
@pytest.mark.parametrize('change', [{'angle_deg': -45}, {'width_m': 2, 'length_m': .25}])
def test_reoriented_row_rechecks_overlap_even_with_the_same_bounding_box(change):
    client, project, crop, bed = _inheritance_fixture('layout-reflected-row')
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180)
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    _measured_bed(bed, '3', '5')
    root = '/openfarmplanner/api/planting-plans/'
    payload = {'crop': crop.pk, 'bed': bed.pk, 'planting_date': today.isoformat()}
    row = {'kind': 'rows', 'angle_deg': 45, 'x_m': 0, 'y_m': 0, 'width_m': .25, 'length_m': 2}
    created = client.post(root, {**payload, 'layout': row}, format='json')
    assert created.status_code == 201, created.content
    blocker = client.post(
        root,
        {
            **payload,
            'layout': {'kind': 'area', 'x_m': 1.13, 'y_m': 0.32, 'width_m': 0.15, 'length_m': 0.23},
        },
        format='json',
    )
    assert blocker.status_code == 201, blocker.content
    current = created.json()
    reshaped = client.post(f"{root}{current['id']}/layout-placement/", {
        'layout': {**row, **change}, 'expected_updated_at': current['updated_at'],
    }, format='json')
    assert reshaped.status_code == 400
    assert reshaped.json()['code'] == 'layout_overlapping_footprint'


@pytest.mark.django_db
@pytest.mark.parametrize('representation', ['area', 'rows'])
def test_attach_an_existing_crop_layout_requires_current_preview(representation):
    client, project, crop, bed = _inheritance_fixture(f'layout-attach-{representation}')
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.id)
    _measured_bed(bed)
    rows = {'row_count': 2, 'row_length_m': Decimal('2.015')} if representation == 'rows' else {}
    plan = PlantingPlan.objects.create(
        project=project, season=season, crop=crop, bed=bed, planting_date=today,
        area_usage_sqm=Decimal('1.00'), notes='Keep this note', **rows,
    )
    url = f'/openfarmplanner/api/planting-plans/{plan.id}/'
    detail = client.get(url).json()
    assert detail['layout_location_id'] == bed.field.location_id
    assert detail['layout'] is None
    if rows:
        assert detail['layout_spacing'] == {'in_row_m': 0.05, 'row_m': 0.25}
    payload = {
        'layout': {'kind': representation, 'x_m': 0.1, 'y_m': 0.2, 'width_m': 0.5, 'length_m': 2},
        'expected_updated_at': detail['updated_at'],
    }
    preview = client.post(f'{url}layout-placement/', payload, format='json')
    assert preview.status_code == 200, preview.content
    before, after = preview.json()['before'], preview.json()['after']
    assert (before['area_sqm'], after['area_sqm']) == ('1.00', '1.00')
    if rows:
        assert (before['row_metres'], after['row_metres']) == ('4.030', '4.000')
    assert before['plants'] == after['plants'] == 80
    plan.refresh_from_db()
    assert plan.layout == {}
    spoiled = client.post(f'{url}layout-placement/', {
        **payload, 'confirmed_allocation': {**after, 'plants': 100},
    }, format='json')
    assert spoiled.status_code == 409, spoiled.content
    assert spoiled.json()['code'] == 'layout_preview_stale'
    committed = client.post(
        f'{url}layout-placement/', {**payload, 'confirmed_allocation': after}, format='json',
    )
    assert committed.status_code == 200, committed.content
    assert (committed.json()['id'], committed.json()['plants_count']) == (plan.pk, 80)
    plan.refresh_from_db()
    assert plan.layout['kind'] == representation
    assert (plan.bed_id, plan.crop_id, plan.planting_date, plan.notes) == (
        bed.id, crop.id, today, 'Keep this note',
    )
    assert PlantingPlan.objects.filter(project=project).count() == 1
    assert client.post(f'{url}layout-placement/', payload, format='json').status_code == 409


@pytest.mark.django_db
def test_attach_crop_layout_previews_recorded_work_and_protects_historical_plans():
    client, project, crop, bed = _inheritance_fixture('layout-protected')
    today = timezone.localdate()
    season = Season.objects.create(
        project=project,
        start_date=today - timedelta(days=30), end_date=today + timedelta(days=180),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.id)
    _measured_bed(bed)
    plan = PlantingPlan.objects.create(
        project=project, season=season, crop=crop, bed=bed, planting_date=today,
        area_usage_sqm=Decimal('1.00'), actual_sowing_date=today,
    )
    url = f'/openfarmplanner/api/planting-plans/{plan.id}/'
    detail = client.get(url).json()
    payload = {
        'layout': {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 0.5, 'length_m': 3},
        'expected_updated_at': detail['updated_at'],
    }
    response = client.post(f'{url}layout-placement/', payload, format='json')
    assert response.status_code == 200, response.content
    assert response.json()['recorded_work']['events']['items'] == [
        {'kind': 'sowing', 'date': today.isoformat(), 'year': None},
    ]
    Season.objects.filter(pk=season.pk).update(end_date=today - timedelta(days=1))
    assert client.get(url).json()['layout_location_id'] is None
    response = client.post(f'{url}layout-placement/', payload, format='json')
    assert response.status_code == 409, response.content
    assert response.json()['code'] == 'layout_placement_unavailable'
    plan.refresh_from_db()
    assert (plan.layout, plan.actual_sowing_date, plan.area_usage_sqm) == (
        {}, today, Decimal('1.00'),
    )


def _recorded_layout_fixture(slug: str) -> tuple[APIClient, PlantingPlan]:
    client, project, crop, bed = _inheritance_fixture(slug)
    crop.harvest_method = 'per_sqm'
    crop.expected_yield = Decimal('2')
    crop.seed_rate_value = Decimal('1')
    crop.seed_rate_unit = 'seeds_per_plant'
    crop.save(update_fields=[
        'harvest_method', 'expected_yield', 'seed_rate_value', 'seed_rate_unit',
    ])
    _measured_bed(bed)
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today - timedelta(days=40),
        end_date=today + timedelta(days=180),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    created = client.post('/openfarmplanner/api/planting-plans/', {
        'crop': crop.pk, 'bed': bed.pk, 'planting_date': today,
        'layout': {'kind': 'rows', 'x_m': 0, 'y_m': 0, 'width_m': 0.5, 'length_m': 2},
    }, format='json')
    assert created.status_code == 201, created.content
    return client, PlantingPlan.objects.get(pk=created.json()['id'])


def _layout_correction(
    client: APIClient, plan: PlantingPlan, **changes: object,
) -> tuple[str, dict, Response]:
    url = f'/openfarmplanner/api/planting-plans/{plan.pk}/layout-placement/'
    draft = {'layout': {**plan.layout, 'width_m': 0.75},
             'expected_updated_at': plan.updated_at.isoformat(), **changes}
    return url, draft, client.post(url, draft, format='json')


def _confirm_layout(client: APIClient, url: str, draft: dict, preview: dict) -> Response:
    return client.post(url, {
        **draft,
        'expected_updated_at': preview['expected_updated_at'],
        'confirmed_allocation': preview['after'],
        'confirmation_token': preview['confirmation_token'],
    }, format='json')


@pytest.mark.django_db
@pytest.mark.parametrize(('field', 'event'), [
    ('actual_propagation_start_date', 'propagation'),
    ('actual_sowing_date', 'sowing'),
    ('actual_transplanting_date', 'transplanting'),
    ('actual_harvest_start_date', 'harvest_start'),
    ('recorded_harvest_end_date', 'harvest_end'),
])
def test_recorded_layout_correction_requires_specific_actual_confirmation(
    field: str, event: str,
) -> None:
    client, plan = _recorded_layout_fixture(f'layout-actual-{event}')
    today = timezone.localdate()
    setattr(plan, field, today)
    plan.save(update_fields=[field, 'updated_at'])
    url, draft, response = _layout_correction(client, plan)
    assert response.status_code == 200, response.content
    preview = response.json()
    assert preview['recorded_work']['events']['items'] == [
        {'kind': event, 'date': today.isoformat(), 'year': None},
    ]
    assert [preview[side]['plants'] for side in ('before', 'after')] == [80, 120]
    head = BatchOperation.objects.filter(project=plan.project).count()
    rejected = client.post(url, {**draft, 'confirmed_allocation': preview['after']}, format='json')
    assert rejected.status_code == 409
    assert rejected.json()['code'] == 'layout_work_changed'
    plan.refresh_from_db()
    assert plan.layout['width_m'] == 0.5
    assert BatchOperation.objects.filter(project=plan.project).count() == head

    saved = _confirm_layout(client, url, draft, preview)
    assert saved.status_code == 200, saved.content
    assert saved.json()['plants_count'] == 120
    plan.refresh_from_db()
    assert getattr(plan, field) == today
    assert plan.row_count == 3 and plan.row_length_m == Decimal('2.000')
    undo_batch_id = saved.json()['undo_batch_id']
    undo = client.post(f'/openfarmplanner/api/history/batch/{undo_batch_id}/revert/')
    assert undo.status_code == 200, undo.content
    plan.refresh_from_db()
    assert getattr(plan, field) == today
    assert plan.row_count == 2


@pytest.mark.django_db
def test_layout_correction_refreshes_new_actuals_and_linked_records_on_confirmation() -> None:
    client, plan = _recorded_layout_fixture('layout-recorded-stale')
    today = timezone.localdate()
    task_response = client.post('/openfarmplanner/api/tasks/', {
        'planting_plan': plan.pk, 'season': plan.season_id, 'title': 'Completed task',
        'status': 'completed',
    }, format='json')
    assert task_response.status_code == 201, task_response.content
    task = Task.objects.get(pk=task_response.json()['id'])
    url, draft, response = _layout_correction(client, plan)
    assert response.status_code == 200
    preview = response.json()
    assert preview['recorded_work'] is None

    plan.harvest_occurrence_actuals = {'occurrences': {
        str(today.year): {'start_date': today.isoformat(), 'end_date': None},
    }}
    plan.save(update_fields=['harvest_occurrence_actuals', 'updated_at'])
    stale = _confirm_layout(client, url, draft, preview)
    assert stale.status_code == 409, stale.content
    fresh = stale.json()['preview']
    assert stale.json()['code'] == 'layout_work_changed'
    assert fresh['recorded_work']['events']['items'] == [
        {'kind': 'harvest_start', 'date': today.isoformat(), 'year': today.year},
    ]

    harvest = client.post('/openfarmplanner/api/harvests/', {
        'crop': plan.crop_id, 'date': today + timedelta(days=75), 'quantity': '90', 'unit': 'kg',
        'allocations': [{'planting_plan': plan.pk, 'quantity': '80'}],
    }, format='json')
    assert harvest.status_code == 201, harvest.content
    allocation = HarvestAllocation.objects.get(harvest_id=harvest.json()['id'])
    loss = _add_layout_loss(client, plan, 'partial', 'percent', 25)
    plan_url = url.removesuffix('layout-placement/')
    before_harvest = client.get(plan_url).json()['actual_harvest']
    assert Decimal(str(before_harvest['forecast_kg'])) == Decimal('2')
    assert compute_plan_requirement(plan).value == Decimal('80')
    stale = _confirm_layout(client, url, draft, fresh)
    assert stale.status_code == 409, stale.content
    assert stale.json()['code'] == 'layout_work_changed'
    latest = stale.json()['preview']
    assert latest['recorded_work']['harvests']['items'][0]['quantity'] == 80
    assert latest['recorded_work']['harvests']['items'][0]['unit'] == 'kg'
    assert latest['recorded_work']['losses']['items'][0]['id'] == loss.pk
    saved = _confirm_layout(client, url, draft, latest)
    assert saved.status_code == 200, saved.content
    plan.refresh_from_db()
    assert plan.layout['width_m'] == 0.75
    assert plan.harvest_occurrence_actuals['occurrences'][str(today.year)]['start_date'] == (
        today.isoformat()
    )
    assert compute_plan_requirement(plan).value == Decimal('120')
    after_harvest = client.get(plan_url).json()['actual_harvest']
    assert Decimal(str(after_harvest['forecast_kg'])) == Decimal('3')
    assert after_harvest['quantities'] == before_harvest['quantities']
    assert plan.harvest_allocations.get().pk == allocation.pk
    assert plan.crop_losses.get().pk == loss.pk
    task.refresh_from_db()
    assert task.status == 'completed' and task.planting_plan_id == plan.pk


def _add_layout_loss(
    client: APIClient, plan: PlantingPlan, loss_type: str, unit: str, amount: Decimal | int | None,
) -> CropLoss:
    response = client.post('/openfarmplanner/api/crop-losses/', {
        'planting_plan': plan.pk, 'date': timezone.localdate(), 'loss_type': loss_type,
        'cause': 'frost', 'extent_unit': unit, 'extent_value': amount,
    }, format='json')
    assert response.status_code == 201, response.content
    return CropLoss.objects.get(pk=response.json()['id'])


@pytest.mark.django_db
def test_comparable_loss_blocks_layout_without_summing_other_incidents() -> None:
    client, plan = _recorded_layout_fixture('layout-loss-comparison')
    losses = [
        ('partial', 'plants', 70), ('partial', 'plants', 70),
        ('partial', 'sqm', Decimal('0.2')), ('partial', 'percent', 100),
        ('total', '', None),
    ]
    for kind, unit, value in losses:
        _add_layout_loss(client, plan, kind, unit, value)
    url, draft, response = _layout_correction(client, plan, layout={**plan.layout, 'length_m': 1.8})
    assert response.status_code == 200, response.content
    assert response.json()['after']['plants'] == 72
    committed = _confirm_layout(client, url, draft, response.json())
    assert committed.status_code == 200, committed.content
    plan.refresh_from_db()

    _, _, blocked = _layout_correction(client, plan, layout={**plan.layout, 'width_m': 0.25})
    assert blocked.status_code == 409, blocked.content
    assert blocked.json()['code'] == 'layout_allocation_conflict'
    assert blocked.json()['record']['unit'] == 'plants'
    assert blocked.json()['record']['recorded'] == 70
    assert blocked.json()['record']['proposed'] == 36

    for incident in plan.crop_losses.filter(extent_unit='plants'):
        deleted = client.delete(f'/openfarmplanner/api/crop-losses/{incident.pk}/')
        assert deleted.status_code == 204, deleted.content
    _, _, blocked_area = _layout_correction(client, plan, layout={**plan.layout, 'length_m': 0.3})
    assert blocked_area.status_code == 409, blocked_area.content
    assert blocked_area.json()['record']['unit'] == 'sqm'
    assert blocked_area.json()['record']['recorded'] == 0.2
    assert blocked_area.json()['record']['proposed'] == 0.15


@pytest.mark.django_db
def test_layout_correction_proof_cannot_authorize_another_footprint() -> None:
    client, plan = _recorded_layout_fixture('layout-confirmation-with-different-footprint')
    _add_layout_loss(client, plan, 'partial', 'plants', 75)
    url, draft, response = _layout_correction(client, plan)
    assert response.status_code == 200, response.content
    changed = {**draft, 'layout': {**draft['layout'], 'x_m': 0.1}}
    rejected = _confirm_layout(client, url, changed, response.json())
    assert rejected.status_code == 409, rejected.content
    assert rejected.json()['code'] == 'layout_work_changed'
    plan.refresh_from_db()
    assert plan.layout['x_m'] == 0 and plan.row_count == 2


@pytest.mark.django_db
def test_layout_undo_does_not_restore_allocation_below_comparable_record() -> None:
    client, plan = _recorded_layout_fixture('layout-undo-comparable-loss')
    loss = _add_layout_loss(client, plan, 'partial', 'plants', 100)
    url, draft, response = _layout_correction(client, plan)
    assert response.status_code == 200, response.content
    saved = _confirm_layout(client, url, draft, response.json())
    assert saved.status_code == 200, saved.content
    undo_batch_id = saved.json()['undo_batch_id']
    undo = client.post(f'/openfarmplanner/api/history/batch/{undo_batch_id}/revert/')
    assert undo.status_code == 409, undo.content
    assert undo.json()['code'] == 'crop_layout_undo_changed'
    plan.refresh_from_db()
    assert plan.row_count == 3 and plan.crop_losses.get().pk == loss.pk


@pytest.mark.django_db
def test_layout_spacing_only_checks_work_and_ordinary_update_cannot_bypass_it() -> None:
    client, plan = _recorded_layout_fixture('layout-checked-spacing')
    plan.actual_sowing_date = timezone.localdate()
    plan.save(update_fields=['actual_sowing_date', 'updated_at'])
    url, draft, response = _layout_correction(
        client, plan, layout=plan.layout, row_spacing_m='0.240',
    )
    assert response.status_code == 200, response.content
    data = response.json()
    assert data['before'] == data['after']
    assert data['before_details']['row_spacing_m'] == 0.25
    assert data['after_details']['row_spacing_m'] == 0.24
    assert data['recorded_work']['events']['count'] == 1
    ordinary = client.patch(url.removesuffix('layout-placement/'), {
        'row_spacing_m': '0.240',
    }, format='json')
    assert ordinary.status_code == 409, ordinary.content
    assert ordinary.json()['code'] == 'layout_confirmation_required'
    saved = _confirm_layout(client, url, draft, data)
    assert saved.status_code == 200, saved.content
    plan.refresh_from_db()
    assert plan.row_spacing_m == Decimal('0.240')

    url, draft, movement = _layout_correction(
        client, plan, layout={**plan.layout, 'x_m': 0.1},
    )
    assert movement.status_code == 200
    assert movement.json()['recorded_work'] is None
    moved = client.post(
        url, {**draft, 'confirmed_allocation': movement.json()['after']}, format='json',
    )
    assert moved.status_code == 200, moved.content
    assert moved.json()['id'] == plan.pk


@pytest.mark.django_db
@pytest.mark.parametrize('undo_can_restore', [True, False])
@pytest.mark.parametrize('kind', ['area', 'rows'])
def test_unplace_layout_preserves_numeric_plan_and_checks_undo(undo_can_restore, kind):
    client, project, crop, bed = _inheritance_fixture(f'layout-remove-{kind}-{undo_can_restore}')
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.id)
    _measured_bed(bed)
    layout = {'kind': kind, 'x_m': 0, 'y_m': 0, 'width_m': 1.2, 'length_m': 3}
    created = client.post('/openfarmplanner/api/planting-plans/', {
        'bed': bed.id, 'crop': crop.id, 'planting_date': today.isoformat(), 'layout': layout,
    }, format='json')
    assert created.status_code == 201, created.content
    plan = PlantingPlan.objects.get(pk=created.json()['id'])
    previous_layout = plan.layout.copy()
    plan.actual_sowing_date = today
    plan.save(update_fields=['actual_sowing_date', 'updated_at'])
    tasks = set(plan.tasks.values_list('pk', flat=True))
    url = f'/openfarmplanner/api/planting-plans/{plan.pk}/'
    payload = {'layout': None, 'expected_updated_at': plan.updated_at.isoformat()}
    preview = client.post(f'{url}layout-placement/', payload, format='json')
    assert preview.status_code == 200, preview.content
    before, after = preview.json()['before'], preview.json()['after']
    assert before == after
    assert after['area_sqm'] == '3.60'
    assert after['row_count'] == (4 if kind == 'rows' else None)
    if kind == 'rows':
        assert (after['row_metres'], after['plants']) == ('12.000', 240)
    assert preview.json()['recorded_work'] is None
    removed = client.post(
        f'{url}layout-placement/', {**payload, 'confirmed_allocation': after}, format='json',
    )
    assert removed.status_code == 200, removed.content
    batch = BatchOperation.objects.get(pk=removed.json()['undo_batch_id'])
    assert batch.operation_type == BatchOperation.TYPE_CROP_LAYOUT_CHANGE
    assert removed.json()['layout'] is None
    assert removed.json()['plant_count_method'] == created.json()['plant_count_method']
    assert set(plan.tasks.values_list('pk', flat=True)) == tasks
    # Batches saved before the spacing editor did not record these optional fields.
    batch.context['_before'].pop('in_row_spacing_m')
    batch.context['_before'].pop('row_spacing_m')
    batch.save(update_fields=['context'])
    if not undo_can_restore:
        # A concurrent bed change can make the exact original footprint invalid.
        _measured_bed(bed, '1.2', '2.5')
    # Members reverse their own unplacing like other checked Graphic layout changes (#2303).
    ProjectMembership.objects.filter(project=project).update(role=ProjectMembership.ROLE_MEMBER)
    undo_url = f'/openfarmplanner/api/history/batch/{batch.pk}/revert/'
    undo = client.post(undo_url)
    plan.refresh_from_db()
    assert (plan.actual_sowing_date, plan.area_usage_sqm, plan.row_count, plan.row_length_m) == (
        today, Decimal('3.60'), after['row_count'], Decimal('3.000') if kind == 'rows' else None,
    )
    if undo_can_restore:
        assert undo.status_code == 200, undo.content
        assert plan.layout == previous_layout
        assert client.post(undo_url).json()['code'] == 'crop_layout_undo_done'
        history = client.get('/openfarmplanner/api/history/project/').json()
        original = next(row for row in history if row.get('batch_id') == batch.pk)
        assert original['batch_context']['is_reverted'] is True
        # Undo returns its own checked receipt: Redo removes the same placement again (#2303).
        reverse = undo.json()['batch_id']
        assert BatchOperation.objects.get(pk=reverse).context['reverted_batch_id'] == batch.pk
        for _cycle in range(2):
            redo = client.post(f'/openfarmplanner/api/history/batch/{reverse}/revert/')
            assert redo.status_code == 200, redo.content
            plan.refresh_from_db()
            assert plan.layout == {}
            assert (plan.area_usage_sqm, plan.row_count) == (Decimal('3.60'), after['row_count'])
            redo_batch = redo.json()['batch_id']
            again = client.post(f"/openfarmplanner/api/history/batch/{redo_batch}/revert/")
            assert again.status_code == 200, again.content
            plan.refresh_from_db()
            assert plan.layout == previous_layout
            reverse = again.json()['batch_id']
        assert PlantingPlan.objects.filter(pk=plan.pk).exists()
    else:
        assert undo.status_code == 409, undo.content
        assert undo.json()['code'] == 'crop_layout_undo_changed'
        assert plan.layout == {}
    assert set(plan.tasks.values_list('pk', flat=True)) == tasks


@pytest.mark.django_db
def test_crop_layout_spacing_preview_save_and_undo_restore_inheritance():
    client, project, crop, bed = _inheritance_fixture('layout-spacing')
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.id)
    _measured_bed(bed)
    layout = {'kind': 'rows', 'x_m': 0, 'y_m': 0, 'width_m': 1.2, 'length_m': 3}
    created = client.post('/openfarmplanner/api/planting-plans/', {
        'bed': bed.id, 'crop': crop.id, 'planting_date': today.isoformat(), 'layout': layout,
    }, format='json')
    assert created.status_code == 201, created.content
    plan = PlantingPlan.objects.get(pk=created.json()['id'])
    url = f'/openfarmplanner/api/planting-plans/{plan.pk}/layout-placement/'
    payload = {
        'layout': layout, 'expected_updated_at': plan.updated_at.isoformat(),
        'in_row_spacing_m': '0.100', 'row_spacing_m': '0.400',
    }
    preview = client.post(url, payload, format='json')
    assert preview.status_code == 200, preview.content
    before, after = preview.json()['before'], preview.json()['after']
    assert (before['row_count'], before['plants'], after['row_count'], after['plants']) == (
        4, 240, 3, 90,
    )
    assert before['area_sqm'] == after['area_sqm'] == '3.60'
    plan.refresh_from_db()
    assert (plan.row_spacing_m, plan.in_row_spacing_m) == (None, None)
    saved = client.post(url, {**payload, 'confirmed_allocation': after}, format='json')
    assert saved.status_code == 200, saved.content
    assert saved.json()['layout_spacing'] == {'in_row_m': 0.1, 'row_m': 0.4}
    batch_id = saved.json()['undo_batch_id']
    assert client.post(f'/openfarmplanner/api/history/batch/{batch_id}/revert/').status_code == 200
    plan.refresh_from_db()
    assert (plan.row_count, plan.row_spacing_m, plan.in_row_spacing_m) == (4, None, None)


@pytest.mark.django_db
def test_successive_crop_layout_saves_undo_and_redo_one_after_another(in_season_2026):
    """Direct edits save each value (#2349); checked Undo and Redo walk back through all of them."""
    client, project, crop, bed = _inheritance_fixture('layout-successive-undo')
    _with_season(client, project)
    _measured_bed(bed)
    layout = {'kind': 'rows', 'x_m': 0, 'y_m': 0, 'width_m': 0.5, 'length_m': 3}
    created = client.post('/openfarmplanner/api/planting-plans/', {
        'bed': bed.id, 'crop': crop.id, 'planting_date': '2026-04-01', 'layout': layout,
    }, format='json')
    assert created.status_code == 201, created.content
    plan = PlantingPlan.objects.get(pk=created.json()['id'])
    url = f'/openfarmplanner/api/planting-plans/{plan.pk}/layout-placement/'
    revert = '/openfarmplanner/api/history/batch/{}/revert/'

    def width() -> float:
        plan.refresh_from_db()
        return plan.layout['width_m']

    def save(width_m: float) -> int:
        plan.refresh_from_db()
        payload = {
            'layout': {**layout, 'width_m': width_m},
            'expected_updated_at': plan.updated_at.isoformat(),
        }
        preview = client.post(url, payload, format='json')
        assert preview.status_code == 200, preview.content
        saved = client.post(url, {
            **payload, 'confirmed_allocation': preview.json()['after'],
            'confirmation_token': preview.json()['confirmation_token'],
        }, format='json')
        assert saved.status_code == 200, saved.content
        return saved.json()['undo_batch_id']

    def undo(batch_id: int) -> int:
        response = client.post(revert.format(batch_id))
        assert response.status_code == 200, response.content
        return response.json()['batch_id']

    steps = [save(width_m) for width_m in (0.6, 0.7, 0.8)]
    redos = [undo(batch_id) for batch_id in reversed(steps)]
    assert width() == 0.5
    redone = [undo(batch_id) for batch_id in reversed(redos)]
    assert width() == 0.8
    assert undo(redone[-1]) and width() == 0.7

    # An ordinary edit in between is a later change that the older step must not overwrite.
    changed = client.patch(
        f'/openfarmplanner/api/planting-plans/{plan.pk}/', {'notes': 'Hand'}, format='json',
    )
    assert changed.status_code == 200, changed.content
    refused = client.post(revert.format(redone[1]))
    assert refused.status_code == 409, refused.content
    assert refused.json()['code'] == 'crop_layout_undo_changed'
    assert width() == 0.7


@pytest.mark.django_db
def test_crop_layouts_respect_space_and_time_alongside_unlocated_plans():
    client, project, crop, bed = _inheritance_fixture('layout-capacity')
    Crop.objects.filter(pk=crop.pk).update(
        growth_duration_pre_cultivation_days=9, harvest_duration_days=0,
    )
    _measured_bed(bed)
    other_bed = Bed.objects.create(name='Other bed', field=bed.field, project=project)
    _with_season(client, project)
    url = '/openfarmplanner/api/planting-plans/'
    layout = {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 0.5, 'length_m': 2}
    first_plan = {
        'bed': bed.pk, 'crop': crop.pk, 'planting_date': '2026-04-01',
        'layout': layout,
    }
    first = client.post(url, first_plan, format='json')
    assert first.status_code == 201, first.content
    adjacent = client.post(url, {**first_plan, 'layout': {**layout, 'x_m': 0.5}}, format='json')
    assert adjacent.status_code == 201, adjacent.content

    overlapping = client.post(url, {**first_plan, 'layout': {**layout, 'x_m': 0.25}}, format='json')
    assert overlapping.status_code == 400, overlapping.content
    assert overlapping.json()['code'] == 'layout_overlapping_footprint'
    succession = client.post(url, {
        **first_plan, 'planting_date': '2026-04-11',
    }, format='json')
    assert succession.status_code == 201, succession.content
    bad_date = client.patch(f"{url}{succession.json()['id']}/", {
        'planting_date': '2026-04-10',
    }, format='json')
    assert bad_date.status_code == 400, bad_date.content
    assert bad_date.json()['code'] == 'layout_overlapping_footprint'

    first_url = f"{url}{first.json()['id']}/"
    extended = client.patch(first_url, {'planned_harvest_end_date': '2026-04-11'}, format='json')
    assert extended.status_code == 400, extended.content
    assert extended.json()['code'] == 'layout_overlapping_footprint'
    stored = client.get(first_url).json()
    assert stored['harvest_end_date'] == '2026-04-10'
    assert not stored['harvest_end_date_is_explicit']

    # Unlocated allocations constrain area without acquiring exclusive geometry.
    ordinary = {**first_plan, 'planting_date': '2026-04-11', 'layout': None}
    overbooked = client.post(url, {**ordinary, 'area_usage_sqm': '3.00'}, format='json')
    assert overbooked.status_code == 400, overbooked.content
    assert overbooked.json()['code'] == 'layout_bed_capacity'
    booked = client.post(url, {**ordinary, 'area_usage_sqm': '2.00'}, format='json')
    assert booked.status_code == 201, booked.content
    enlarged = client.patch(
        f"{url}{booked.json()['id']}/", {'area_usage_sqm': '3.00'}, format='json',
    )
    assert enlarged.status_code == 400, enlarged.content
    assert enlarged.json()['code'] == 'layout_bed_capacity'
    elsewhere = client.post(
        url, {**ordinary, 'bed': other_bed.pk, 'area_usage_sqm': '3.00'}, format='json',
    )
    assert elsewhere.status_code == 201, elsewhere.content
    moved = client.patch(f"{url}{elsewhere.json()['id']}/", {'bed': bed.pk}, format='json')
    assert moved.status_code == 400, moved.content
    assert moved.json()['code'] == 'layout_bed_capacity'
    stem = client.post(url, {
        **ordinary, 'placement_mode': 'individual_bed', 'individual_count': 1,
    }, format='json')
    assert stem.status_code == 201, stem.content
    too_much = client.post(url, {**ordinary, 'layout': {**layout, 'x_m': 0.5}}, format='json')
    assert too_much.status_code == 400, too_much.content
    assert too_much.json()['code'] == 'layout_bed_capacity'


@pytest.mark.django_db
@pytest.mark.parametrize(
    ('length_m', 'width_m', 'expected_bed_area', 'expected_plan_area'),
    [
        (1.2, 1.2, Decimal('1.4'), '1.44'),
        (1.25, 0.75, Decimal('0.9'), '0.94'),
        (1.2, 2.4, Decimal('2.9'), '2.88'),
        (1.2, 10.0, Decimal('12.0'), '12.00'),
    ],
)
def test_full_bed_layout_is_allowed_when_stored_bed_area_rounds_down(
    length_m, width_m, expected_bed_area, expected_plan_area,
):
    """A Graphic layout covering a whole bed fits even when Bed.area_sqm rounds down (#3303)."""
    client, project, crop, bed = _inheritance_fixture(f'full-bed-{length_m}-{width_m}')
    crop.growth_duration_days = 10
    crop.save(update_fields=['growth_duration_days'])
    bed.length_m = length_m
    bed.width_m = width_m
    bed.save()
    bed.refresh_from_db()
    assert bed.area_sqm == expected_bed_area
    _with_season(client, project)

    url = '/openfarmplanner/api/planting-plans/'
    full = client.post(url, {
        'bed': bed.pk,
        'crop': crop.pk,
        'planting_date': '2026-04-01',
        'layout': {
            'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': width_m, 'length_m': length_m,
        },
    }, format='json')
    assert full.status_code == 201, full.content
    assert full.json()['area_usage_sqm'] == expected_plan_area

    # A genuinely over-capacity concurrent plan is still rejected.
    extra = client.post(url, {
        'bed': bed.pk,
        'crop': crop.pk,
        'planting_date': '2026-04-01',
        'area_usage_sqm': '0.05',
    }, format='json')
    assert extra.status_code == 400, extra.content
    assert extra.json()['code'] == 'layout_bed_capacity'


@pytest.mark.django_db
def test_two_concurrent_layouts_fill_rounded_down_bed_and_reject_excess():
    """Two concurrent layouts filling 1.2 x 1.2 m (1.44 m²) fit; 1.45 m² is rejected (#3303)."""
    client, project, crop, bed = _inheritance_fixture('two-layouts-rounded-down')
    crop.growth_duration_days = 10
    crop.save(update_fields=['growth_duration_days'])
    bed.length_m = 1.2
    bed.width_m = 1.2
    bed.save()
    assert bed.area_sqm == Decimal('1.4')
    _with_season(client, project)

    url = '/openfarmplanner/api/planting-plans/'
    first = client.post(url, {
        'bed': bed.pk, 'crop': crop.pk, 'planting_date': '2026-04-01',
        'layout': {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 0.6, 'length_m': 1.2},
    }, format='json')
    second = client.post(url, {
        'bed': bed.pk, 'crop': crop.pk, 'planting_date': '2026-04-01',
        'layout': {'kind': 'area', 'x_m': 0.6, 'y_m': 0, 'width_m': 0.6, 'length_m': 1.2},
    }, format='json')
    assert first.status_code == 201, first.content
    assert second.status_code == 201, second.content
    assert first.json()['area_usage_sqm'] == '0.72'
    assert second.json()['area_usage_sqm'] == '0.72'

    over = client.post(url, {
        'bed': bed.pk, 'crop': crop.pk, 'planting_date': '2026-04-01',
        'area_usage_sqm': '0.01',
    }, format='json')
    assert over.status_code == 400, over.content
    assert over.json()['code'] == 'layout_bed_capacity'


@pytest.mark.django_db
def test_crop_timing_update_cannot_extend_a_layout_into_a_successor():
    client, project, successor, bed = _inheritance_fixture('layout-crop-timing')
    first_crop = Crop.objects.create(name='First crop', project=project, growth_duration_days=9)
    _measured_bed(bed)
    _with_season(client, project)
    area = {
        'bed': bed.pk,
        'layout': {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 0.5, 'length_m': 2},
    }
    plan_url = '/openfarmplanner/api/planting-plans/'
    first = client.post(plan_url, {
        **area, 'crop': first_crop.pk, 'planting_date': '2026-04-01',
    }, format='json')
    assert first.status_code == 201, first.content
    following = client.post(plan_url, {
        **area, 'crop': successor.pk, 'planting_date': '2026-04-11',
    }, format='json')
    assert following.status_code == 201, following.content

    crop_url = f'/openfarmplanner/api/crops/{first_crop.pk}/'
    conflict = client.patch(crop_url, {'growth_duration_days': 10}, format='json')
    assert conflict.status_code == 409, conflict.content
    assert conflict.json()['code'] == 'layout_overlapping_footprint'
    first_crop.refresh_from_db()
    assert first_crop.growth_duration_days == 9
    plan = PlantingPlan.objects.get(pk=first.json()['id'])
    assert plan.harvest_date == date(2026, 4, 10)


@pytest.mark.django_db
@pytest.mark.parametrize('inherited', [False, True])
def test_configuring_perennial_schedule_keeps_a_recorded_conflicting_start(inherited):
    client, project, variety, bed = _inheritance_fixture(f'layout-crop-schedule-{inherited}')
    general = Crop.objects.get(project=project, crop_species=variety.crop_species, variety='')
    general.life_cycle = 'perennial'
    general.planning_type = 'perennial'
    general.standing_time_years = 5
    general.save(update_fields=['life_cycle', 'planning_type', 'standing_time_years'])
    annual = Crop.objects.create(name='Earlier crop', project=project, growth_duration_days=9)
    _measured_bed(bed)
    _with_season(client, project)
    plan_url = '/openfarmplanner/api/planting-plans/'
    footprint = {
        'bed': bed.pk,
        'layout': {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 0.5, 'length_m': 2},
    }
    first = client.post(plan_url, {
        **footprint, 'crop': annual.pk, 'planting_date': '2026-04-01',
    }, format='json')
    assert first.status_code == 201, first.content
    following = client.post(plan_url, {
        **footprint, 'crop': variety.pk if inherited else general.pk, 'planting_date': '2026-04-11',
        'cultivation_type': 'pre_cultivation',
    }, format='json')
    assert following.status_code == 201, following.content
    assert 'capacity_warning' not in following.json()
    plan_detail = f"{plan_url}{following.json()['id']}/"
    # Reality is saved; the overlap it reveals comes back as a warning (#2371).
    recorded = client.patch(plan_detail, {'actual_transplanting_date': '2026-04-10'}, format='json')
    assert recorded.status_code == 200, recorded.content
    assert recorded.json()['capacity_warning']['code'] == 'layout_overlapping_footprint'
    assert recorded.json()['operational_start_date'] == '2026-04-10'
    assert recorded.json()['planting_date'] == '2026-04-11'

    crop_url = f'/openfarmplanner/api/crops/{general.pk}/'
    payload = {'annual_harvest_window': '06-01/07-31'}
    configured = client.patch(crop_url, payload, format='json')
    assert configured.status_code == 200, configured.content
    assert configured.json()['annual_harvest_window'] == payload['annual_harvest_window']
    assert client.get(plan_detail).json()['actual_transplanting_date'] == '2026-04-10'


@pytest.mark.django_db
def test_concurrent_layout_save_returns_retryable_allocation_conflict(monkeypatch):
    client, project, crop, bed = _inheritance_fixture('layout-project-locked')
    _measured_bed(bed)
    _with_season(client, project)
    url = '/openfarmplanner/api/planting-plans/'
    payload = {
        'bed': bed.pk, 'crop': crop.pk, 'planting_date': '2026-04-01',
        'layout': {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 0.5, 'length_m': 2},
    }

    def project_busy(_project_id):
        raise GeneralCropIdentityConflict()

    with monkeypatch.context() as locked:
        locked.setattr('farm.services.bed_capacity.lock_crop_project', project_busy)
        rejected = client.post(url, payload, format='json')
    assert rejected.status_code == 409, rejected.content
    assert rejected.json()['code'] == 'layout_allocation_busy'
    assert not PlantingPlan.objects.filter(project=project).exists()
    retried = client.post(url, payload, format='json')
    assert retried.status_code == 201, retried.content


@pytest.mark.django_db
@pytest.mark.parametrize(('method', 'actual_field'), [
    ('direct_sowing', 'actual_sowing_date'),
    ('pre_cultivation', 'actual_transplanting_date'),
])
def test_recorded_perennial_start_warns_about_a_placed_footprint(method, actual_field):
    client, project, annual, bed = _inheritance_fixture(f'layout-actual-{method}')
    Crop.objects.filter(pk=annual.pk).update(
        growth_duration_pre_cultivation_days=9, harvest_duration_days=0,
    )
    perennial = Crop.objects.create(
        name='Perennial', project=project, life_cycle='perennial', planning_type='perennial',
        standing_time_years=5,
        annual_harvest_window='06-01/07-31', cultivation_type=method, cultivation_types=[method],
    )
    _measured_bed(bed)
    _with_season(client, project)
    url = '/openfarmplanner/api/planting-plans/'
    footprint = {
        'bed': bed.pk,
        'layout': {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 0.5, 'length_m': 2},
    }
    first = client.post(url, {
        **footprint, 'crop': annual.pk, 'planting_date': '2026-04-01',
    }, format='json')
    assert first.status_code == 201, first.content
    following = client.post(url, {
        **footprint, 'crop': perennial.pk, 'planting_date': '2026-04-11',
        'cultivation_type': method,
    }, format='json')
    assert following.status_code == 201, following.content
    detail = f"{url}{following.json()['id']}/"

    # Recording the earlier start saves reality and warns about the overlap (#2371).
    recorded = client.patch(detail, {actual_field: '2026-04-10'}, format='json')
    assert recorded.status_code == 200, recorded.content
    assert recorded.json()['capacity_warning']['code'] == 'layout_overlapping_footprint'
    assert recorded.json()[actual_field] == '2026-04-10'
    assert recorded.json()['layout']['width_m'] == '0.50'
    # A new prospective plan is still checked against the recorded occupancy.
    future = client.post(url, {
        **footprint, 'crop': annual.pk, 'planting_date': '2026-05-01',
    }, format='json')
    assert future.status_code == 400, future.content
    assert future.json()['code'] == 'layout_overlapping_footprint'
    corrected = client.patch(detail, {actual_field: '2026-04-12'}, format='json')
    assert corrected.status_code == 200, corrected.content
    assert 'capacity_warning' not in corrected.json()


@pytest.mark.django_db
def test_crop_layout_placement_and_undo_recheck_other_plans_on_the_bed():
    client, project, crop, bed = _inheritance_fixture('layout-concurrent-space')
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    _measured_bed(bed)
    url = '/openfarmplanner/api/planting-plans/'
    left = {'kind': 'area', 'x_m': 0, 'y_m': 0, 'width_m': 0.5, 'length_m': 2}
    right = {**left, 'x_m': 0.5}
    same_day = {'bed': bed.pk, 'crop': crop.pk, 'planting_date': today.isoformat()}
    created = client.post(url, {**same_day, 'layout': left}, format='json')
    assert created.status_code == 201, created.content
    plan = PlantingPlan.objects.get(pk=created.json()['id'])
    placement = f'{url}{plan.pk}/layout-placement/'
    payload = {'layout': right, 'expected_updated_at': plan.updated_at.isoformat()}
    preview = client.post(placement, payload, format='json')
    assert preview.status_code == 200, preview.content

    other_plan = client.post(url, {**same_day, 'layout': right}, format='json')
    assert other_plan.status_code == 201, other_plan.content
    save_input = {**payload, 'confirmed_allocation': preview.json()['after']}
    rejected = client.post(placement, save_input, format='json')
    assert rejected.status_code == 400, rejected.content
    assert rejected.json()['code'] == 'layout_overlapping_footprint'
    plan.refresh_from_db()
    assert plan.layout == left
    assert client.delete(f"{url}{other_plan.json()['id']}/").status_code == 204

    moved = client.post(placement, save_input, format='json')
    assert moved.status_code == 200, moved.content
    assert client.post(url, {**same_day, 'layout': left}, format='json').status_code == 201
    undo_url = f"/openfarmplanner/api/history/batch/{moved.json()['undo_batch_id']}/revert/"
    undo = client.post(undo_url)
    assert undo.status_code == 409, undo.content
    assert undo.json()['code'] == 'crop_layout_undo_changed'
    plan.refresh_from_db()
    assert plan.layout == right


@pytest.mark.django_db
@pytest.mark.parametrize('representation', ['area', 'rows'])
def test_pure_crop_layout_moves_have_checked_undo_and_redo(representation):
    client, project, crop, bed = _inheritance_fixture(f'layout-pure-move-{representation}')
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    _measured_bed(bed)
    root = '/openfarmplanner/api/planting-plans/'
    initial = {'kind': representation, 'x_m': 0, 'y_m': 0, 'width_m': 0.5, 'length_m': 2}
    created = client.post(root, {
        'crop': crop.pk, 'bed': bed.pk, 'planting_date': today.isoformat(), 'layout': initial,
    }, format='json')
    assert created.status_code == 201, created.content
    url = f"{root}{created.json()['id']}/"

    def move(y):
        current = client.get(url).json()
        payload = {'layout': {**current['layout'], 'y_m': y},
                   'expected_updated_at': current['updated_at']}
        preview = client.post(f'{url}layout-placement/', payload, format='json')
        assert preview.status_code == 200, preview.content
        assert preview.json()['before'] == preview.json()['after']
        response = client.post(f'{url}layout-placement/', {
            **payload, 'confirmed_allocation': preview.json()['after'],
        }, format='json')
        assert response.status_code == 200, response.content
        return response.json()['undo_batch_id']

    def revert(receipt):
        return client.post(f'/openfarmplanner/api/history/batch/{receipt}/revert/')

    before = client.get(url).json()
    saved = client.put(url, {
        'crop': crop.pk, 'bed': bed.pk, 'planting_date': today.isoformat(),
        'layout': before['layout'], 'notes': 'The same layout',
    }, format='json')
    assert saved.status_code == 200, saved.content
    assert saved.json()['layout'] == before['layout']

    first, second = move(0.2), move(0.4)
    assert revert(first).status_code == 409
    undo_second = revert(second)
    assert undo_second.status_code == 200, undo_second.content
    undo_first = revert(first)
    assert undo_first.status_code == 200, undo_first.content
    assert float(client.get(url).json()['layout']['y_m']) == 0
    assert revert(undo_first.json()['batch_id']).status_code == 200
    assert revert(undo_second.json()['batch_id']).status_code == 200
    final = client.get(url).json()
    assert float(final['layout']['y_m']) == 0.4
    assert final['plants_count'] == created.json()['plants_count']

    remove_data = {'layout': None, 'expected_updated_at': final['updated_at']}
    preview = client.post(f'{url}layout-placement/', remove_data, format='json')
    assert preview.status_code == 200, preview.content
    removed = client.post(f'{url}layout-placement/', {
        **remove_data, 'confirmed_allocation': preview.json()['after'],
    }, format='json')
    assert removed.status_code == 200, removed.content
    place_data = {'layout': initial, 'expected_updated_at': removed.json()['updated_at']}
    preview = client.post(f'{url}layout-placement/', place_data, format='json')
    assert preview.status_code == 200, preview.content
    placed = client.post(f'{url}layout-placement/', {
        **place_data, 'confirmed_allocation': preview.json()['after'],
    }, format='json')
    assert placed.status_code == 200, placed.content
    assert client.delete(url).status_code == 204


@pytest.mark.django_db
def test_layouts_are_rejected_with_a_stable_code_instead_of_guessed():
    client, project, sorte, bed = _inheritance_fixture('layout-errors')
    _with_season(client, project)
    url = '/openfarmplanner/api/planting-plans/'
    rows = {'kind': 'rows', 'x_m': 0, 'y_m': 0, 'width_m': 1, 'length_m': 1}

    def code(response) -> str:
        assert response.status_code == 400, response.content
        return response.json()['code']

    plan = {'crop': sorte.id, 'bed': bed.id, 'planting_date': '2026-04-01'}
    def post(layout: dict, **extra: object) -> str:
        return code(client.post(url, {**plan, **extra, 'layout': layout}, format='json'))

    assert post(rows) == 'layout_needs_measured_bed'
    _measured_bed(bed)
    assert post({**rows, 'x_m': 0.5}) == 'layout_outside_bed'
    assert post({**rows, 'margin_m': 0.6}) == 'layout_does_not_fit'
    assert post({**rows, 'kind': 'area'}, row_count=2, row_length_m='1') == (
        'layout_area_needs_area_plan'
    )
    individual = PlantingPlan.objects.create(
        crop=sorte, bed=bed, individual_bed=True, planting_date=date(2026, 4, 1), project=project,
        season=Season.objects.get(project=project),
    )
    individual_url = f'{url}{individual.id}/'
    assert code(client.patch(individual_url, {'layout': rows}, format='json')) == 'layout_needs_bed'

    placed = client.post(url, {**plan, 'layout': rows}, format='json').json()
    other_bed = Bed.objects.create(name='Beet B', field=bed.field, project=project)
    moved = client.patch(f"{url}{placed['id']}/", {'bed': other_bed.id}, format='json')
    assert (moved.status_code, moved.json()['code']) == (409, 'layout_move_bed_unmeasured')
    assert code(client.patch(f"{url}{placed['id']}/", {'bed': None}, format='json')) == (
        'layout_bed_changed'
    )
    assert code(client.patch(f"{url}{placed['id']}/", {'row_count': 9}, format='json')) == (
        'layout_rows_follow_layout'
    )

    wide_crop = Crop.objects.create(
        name='Kürbis',
        project=project,
        cultivation_type='direct_sowing',
        row_spacing_m=2.0,
        distance_within_row_m=2.0,
    )
    assert code(client.patch(f"{url}{placed['id']}/", {'crop': wide_crop.id}, format='json')) == (
        'layout_does_not_fit'
    )


def test_every_layout_error_code_is_registered_for_localization():
    import json
    from pathlib import Path

    from farm.common import save_diagnostics
    from farm.planning.serializers import LAYOUT_ERRORS

    diagnostics_path = Path(save_diagnostics.__file__).with_suffix('.json')
    localized_messages: dict[str, str] = json.loads(
        diagnostics_path.read_text(encoding='utf-8'),
    )['localized_messages']

    missing = sorted(set(LAYOUT_ERRORS) - set(localized_messages))
    assert missing == [], f'LAYOUT_ERRORS missing from save_diagnostics.json: {missing}'

    repo_root = Path(__file__).resolve().parents[3]
    de_locales = repo_root / 'frontend' / 'src' / 'i18n' / 'locales' / 'de'
    if not de_locales.is_dir():
        return

    bundles: dict[str, object] = {}
    for code in sorted(LAYOUT_ERRORS):
        translation_key = localized_messages[code]
        assert ':' in translation_key, f'{code} key must be namespaced: {translation_key!r}'
        namespace, dotted_key = translation_key.split(':', 1)
        if namespace not in bundles:
            bundles[namespace] = json.loads(
                (de_locales / f'{namespace}.json').read_text(encoding='utf-8'),
            )
        current: object = bundles[namespace]
        for segment in dotted_key.split('.'):
            assert isinstance(current, dict) and segment in current, (
                f'Missing German translation {translation_key!r} for LAYOUT_ERRORS[{code!r}]'
            )
            current = current[segment]
        assert isinstance(current, str) and current.strip(), (
            f'Empty German translation {translation_key!r} for LAYOUT_ERRORS[{code!r}]'
        )


@pytest.mark.django_db
def test_individual_plants_take_no_explicit_rows():
    client, project, sorte, bed = _inheritance_fixture('explicit-rows-individual')
    plan = PlantingPlan.objects.create(
        crop=sorte, bed=bed, individual_bed=True, planting_date=date(2026, 4, 1), project=project,
    )
    response = client.patch(
        f'/openfarmplanner/api/planting-plans/{plan.id}/',
        {'row_count': 2, 'row_length_m': '3'}, format='json',
    )
    assert response.status_code == 400
    assert 'row_count' in response.json()


@pytest.mark.django_db
def test_promote_fractional_bed_strip_then_preview_optional_rows(in_season_2026):
    client, project, crop, bed = _inheritance_fixture('automatic-bed-strip')
    _with_season(client, project)
    _measured_bed(bed)
    root = '/openfarmplanner/api/planting-plans/'
    created = client.post(root, {
        'crop': crop.pk, 'bed': bed.pk, 'planting_date': '2026-03-01',
        'area_usage_sqm': '1.00',
    }, format='json').json()
    url = f"{root}{created['id']}/"
    assert created['layout'] is None
    # Harvest starts on 10 May: firm until 14 days later, soft until the harvest end (#2313).
    assert created['bed_layout_period'] == {
        'start': '2026-03-01', 'end': '2026-05-23', 'occupied_end': '2026-05-31',
    }
    strip = {'kind': 'area', 'x_m': 0, 'y_m': 1, 'width_m': 1.2, 'length_m': 0.833333333}
    data = {'layout': strip, 'expected_updated_at': created['updated_at']}
    preview = client.post(f'{url}layout-placement/', data, format='json').json()
    assert preview['before'] == preview['after']
    saved = client.post(f'{url}layout-placement/', {
        **data, 'confirmed_allocation': preview['after'],
    }, format='json').json()
    assert saved['id'] == created['id']
    assert saved['plants_count'] == created['plants_count']
    assert saved['area_usage_sqm'] == '1.00'
    assert saved['layout']['length_m'] == '0.833333333'
    history = "/openfarmplanner/api/history/batch/"
    undo = client.post(f"{history}{saved['undo_batch_id']}/revert/").json()
    assert client.get(url).json()['layout'] is None
    assert client.post(f"{history}{undo['batch_id']}/revert/").status_code == 200
    current = client.get(url).json()
    assert current['layout'] == saved['layout']
    rows = {'layout': {**strip, 'kind': 'rows', 'direction': 'along_length'},
            'expected_updated_at': current['updated_at']}
    preview = client.post(f'{url}layout-placement/', rows, format='json').json()
    assert preview['after']['row_count'] > 0
    assert client.get(url).json()['layout']['kind'] == 'area'
    saved_rows = client.post(f'{url}layout-placement/', {
        **rows, 'confirmed_allocation': preview['after'],
    }, format='json')
    assert saved_rows.status_code == 200, saved_rows.content
    assert saved_rows.json()['individual_positions'] == []
    assert PlantingPlan.objects.filter(project=project).count() == 1

    # Switching an ordinary saved rectangle back to an area uses the same
    # checked allocation and history contract, retaining its exact footprint.
    back = {'layout': strip, 'expected_updated_at': saved_rows.json()['updated_at']}
    preview = client.post(f'{url}layout-placement/', back, format='json').json()
    assert preview['before']['row_count'] > 0
    assert preview['after'] == preview['before'] | {
        'plants': created['plants_count'], 'row_count': None, 'row_metres': None,
    }
    assert client.get(url).json()['layout']['kind'] == 'rows'
    restored_area = client.post(f'{url}layout-placement/', {
        **back, 'confirmed_allocation': preview['after'],
    }, format='json')
    assert restored_area.status_code == 200, restored_area.content
    assert restored_area.json()['layout'] == saved['layout']
    undo_batch = restored_area.json()['undo_batch_id']
    assert client.post(f'{history}{undo_batch}/revert/').status_code == 200
    assert client.get(url).json()['layout'] == saved_rows.json()['layout']


@pytest.mark.django_db
def test_previous_row_settings_are_scoped_to_the_project_crop_and_omit_positions():
    client, project, crop, bed = _inheritance_fixture('row-settings')
    _, other_project, other_crop, other_bed = _inheritance_fixture('row-settings-foreign')
    rows = {
        'row_count': 2, 'row_length_m': 4, 'in_row_spacing_m': '0.25',
        'planting_date': date(2026, 3, 5),
    }
    earlier = PlantingPlan.objects.create(project=project, crop=crop, bed=bed, **rows)
    later = PlantingPlan.objects.create(
        project=project, crop=crop, bed=bed, **rows,
        layout={'kind': 'rows', 'direction': 'across_width', 'x_m': 5},
    )
    PlantingPlan.objects.create(project=other_project, crop=other_crop, bed=other_bed, **rows)
    general_crop = Crop.objects.get(project=project, name=crop.name, variety='')
    PlantingPlan.objects.create(project=project, crop=general_crop, bed=bed, **rows)
    PlantingPlan.objects.create(project=project, crop=crop, bed=bed, individual_bed=True)
    PlantingPlan.objects.create(
        project=project, crop=crop, bed=bed, **rows, layout={'kind': 'rows', 'procedural': True},
    )
    PlantingPlan.objects.create(project=project, crop=crop, bed=bed)
    url = '/openfarmplanner/api/planting-plans/row-settings/'
    response = client.get(url, {'crop': crop.id})
    assert response.status_code == 200, response.content
    results = response.json()['results']
    assert [row['id'] for row in results] == [later.id, earlier.id]
    assert results[0]['direction'] == 'across_width'
    assert results[1]['direction'] is None
    assert results[0].keys() == {
        'id', 'planting_date', 'row_count', 'row_length_m',
        'row_spacing_m', 'in_row_spacing_m', 'direction',
    }
    assert client.get(url, {'crop': other_crop.id}).json()['results'] == []
    assert client.get(url, {'crop': 'invalid'}).status_code == 400


@pytest.mark.django_db
def test_drawn_layout_creation_replays_identical_request_id_without_duplicating() -> None:
    from uuid import uuid4

    client, project, crop, bed = _inheritance_fixture('drawn-idempotent')
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    _measured_bed(bed, '3', '5')
    root = '/openfarmplanner/api/planting-plans/'
    request_id = str(uuid4())
    payload = {
        'request_id': request_id,
        'crop': crop.pk,
        'bed': bed.pk,
        'planting_date': today.isoformat(),
        'cultivation_type': 'direct_sowing',
        'layout': {
            'kind': 'rows', 'angle_deg': '0.00', 'x_m': 0.2, 'y_m': 0.2,
            'width_m': 0.4, 'length_m': 2.0, 'procedural': True,
        },
    }
    first = client.post(root, payload, format='json')
    assert first.status_code == 201, first.content
    created = first.json()
    assert created['undo_batch_id'] is not None

    replay = client.post(root, payload, format='json')
    assert replay.status_code == 200, replay.content
    assert replay.json()['id'] == created['id']
    assert replay.json()['undo_batch_id'] == created['undo_batch_id']
    assert PlantingPlan.objects.filter(project=project).count() == 1
    assert BatchOperation.objects.filter(request_id=request_id).count() == 1

    # Reusing the same request_id with different values fails with 409 and never creates a second.
    altered = {**payload, 'layout': {**payload['layout'], 'length_m': 3.0}}
    conflict = client.post(root, altered, format='json')
    assert conflict.status_code == 409, conflict.content
    assert conflict.json()['code'] == 'layout_request_changed'
    assert PlantingPlan.objects.filter(project=project).count() == 1

    # Invalid request_id is rejected cleanly with 400.
    bad = client.post(root, {**payload, 'request_id': 'not-a-uuid'}, format='json')
    assert bad.status_code == 400, bad.content
    assert 'request_id' in bad.json() or 'request_id' in bad.json().get('field_errors', {})

    # Another project/user cannot replay or observe an existing request_id.
    other_client, other_project, other_crop, other_bed = _inheritance_fixture('drawn-foreign')
    other_season = Season.objects.create(
        project=other_project, start_date=today, end_date=today + timedelta(days=180),
    )
    other_client.defaults['HTTP_X_SEASON_ID'] = str(other_season.pk)
    _measured_bed(other_bed, '3', '5')
    foreign = other_client.post(root, {
        **payload, 'crop': other_crop.pk, 'bed': other_bed.pk,
    }, format='json')
    assert foreign.status_code == 409, foreign.content
    assert foreign.json()['code'] == 'layout_request_changed'
    assert PlantingPlan.objects.filter(project=other_project).count() == 0

    # Once undone, replaying the reverted request_id is rejected instead of returning a ghost plan.
    reverted = client.post(f"/openfarmplanner/api/history/batch/{created['undo_batch_id']}/revert/")
    assert reverted.status_code == 200, reverted.content
    after_undo = client.post(root, payload, format='json')
    assert after_undo.status_code == 409, after_undo.content
    assert after_undo.json()['code'] == 'layout_request_changed'
    assert PlantingPlan.objects.filter(project=project).count() == 0


@pytest.mark.django_db
def test_drawn_layout_idempotency_security_guards():
    """Guard request_id against cross-season replay, non-procedural creates, and probing."""
    from uuid import uuid4

    from django.core.files.uploadedfile import SimpleUploadedFile

    client, project, crop, bed = _inheritance_fixture('drawn-idem-sec')
    today = timezone.localdate()
    season_a = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=180),
    )
    season_b = Season.objects.create(
        project=project,
        start_date=today - timedelta(days=5),
        end_date=today + timedelta(days=185),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season_a.pk)
    _measured_bed(bed, '3', '5')
    root = '/openfarmplanner/api/planting-plans/'
    request_id = str(uuid4())
    payload = {
        'request_id': request_id,
        'crop': crop.pk,
        'bed': bed.pk,
        'planting_date': today.isoformat(),
        'cultivation_type': 'direct_sowing',
        'layout': {
            'kind': 'rows', 'angle_deg': '0.00', 'x_m': 0.2, 'y_m': 0.2,
            'width_m': 0.4, 'length_m': 2.0, 'procedural': True,
        },
    }
    first = client.post(root, payload, format='json')
    assert first.status_code == 201, first.content

    # Occupied bed blocks a fresh request_id with overlap, while the original request_id replays.
    fresh = client.post(root, {**payload, 'request_id': str(uuid4())}, format='json')
    assert fresh.status_code == 400 and fresh.json()['code'] == 'layout_overlapping_footprint'
    replayed = client.post(root, payload, format='json')
    assert replayed.status_code == 200 and replayed.json()['id'] == first.json()['id']

    # Replaying identical JSON body with a different X-Season-Id header returns 409.
    cross_season = client.post(
        root, payload, format='json', HTTP_X_SEASON_ID=str(season_b.pk),
    )
    assert cross_season.status_code == 409, cross_season.content
    assert cross_season.json()['code'] == 'layout_request_changed'

    # Non-procedural create with request_id is rejected with 400 (never silently non-idempotent).
    non_proc = client.post(root, {
        'request_id': str(uuid4()), 'crop': crop.pk, 'bed': bed.pk,
        'planting_date': today.isoformat(), 'area_usage_sqm': '1.00',
    }, format='json')
    assert non_proc.status_code == 400, non_proc.content

    # Empty/invalid body from another project with Project A's UUID returns 400 (no UUID oracle).
    other_client, _, _, _ = _inheritance_fixture('drawn-idem-probe')
    probe = other_client.post(root, {'request_id': request_id}, format='json')
    assert probe.status_code == 400, probe.content

    # Multipart upload with a file + request_id returns 400 cleanly (never 500 TypeError).
    multipart = client.post(root, {
        'request_id': str(uuid4()),
        'file': SimpleUploadedFile('a.txt', b'hello', content_type='text/plain'),
    }, format='multipart')
    assert multipart.status_code == 400, multipart.content


@pytest.mark.django_db
def test_fixed_row_plant_count_validation_consumers_graphic_and_saved_plans():
    """Issue #3407: exact fixed plant count for explicit rows across every consumer."""
    from farm.projects.tabular_export import build_project_dataset
    from farm.services.seed_demand import compute_plan_requirement
    from farm.services.yield_calendar import compute_plan_expected_yield
    from farm.services.young_plant_demand import build_young_plant_demand_rows

    client, project, crop, bed = _inheritance_fixture('fixed-row-count')
    crop.row_spacing_m = 0.30
    crop.distance_within_row_m = 0.15
    crop.cultivation_types = ['pre_cultivation', 'direct_sowing']
    crop.seed_rate_direct_value = Decimal('2')
    crop.seed_rate_direct_unit = 'seeds_per_plant'
    crop.harvest_method = 'per_plant'
    crop.expected_yield = Decimal('0.5')
    crop.save()
    today = timezone.localdate()
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=364),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    _measured_bed(bed, '0.75', '30')
    root = '/openfarmplanner/api/planting-plans/'

    # Existing saved row plan with legacy quantity=500 and row_plant_count=None stays at 600.
    legacy = PlantingPlan.objects.create(
        project=project, season=season, crop=crop, bed=bed,
        planting_date=today, cultivation_type='purchased_transplant',
        quantity=500, area_usage_sqm=Decimal('22.50'),
        row_count=3, row_length_m=Decimal('30.000'),
    )
    legacy_resp = client.get(f'{root}{legacy.pk}/')
    assert legacy_resp.status_code == 200
    assert legacy_resp.json()['plants_count'] == 600
    assert legacy_resp.json()['row_plant_count'] is None

    # Enter 500 fixed plants on 3 rows of 25.05 m (18.79 m²): exact 500 everywhere.
    saved = client.patch(f'{root}{legacy.pk}/', {
        'row_count': 3, 'row_length_m': '25.05', 'row_plant_count': 500,
        'area_usage_sqm': '18.79',
    }, format='json')
    assert saved.status_code == 200, saved.content
    assert saved.json()['plants_count'] == 500
    assert saved.json()['row_plant_count'] == 500

    # Remaining free bed area (22.50 - 18.79 = 3.71 m²) fits another plan in the same period.
    second = client.post(f'{root}?check_bed_area=true', {
        'crop': crop.pk, 'bed': bed.pk, 'planting_date': today.isoformat(),
        'cultivation_type': 'direct_sowing', 'area_usage_sqm': '3.71',
    }, format='json')
    assert second.status_code == 201, second.content
    assert client.delete(f'{root}{second.json()["id"]}/').status_code == 204

    # Consumers: young-plant demand (500 + 10% = 550), seed demand (1000), yield (250 kg).
    legacy.refresh_from_db()
    demand_rows = build_young_plant_demand_rows(
        project=project, language_code='en', season_id=season.pk, reserve_percent=Decimal('10'),
    )
    assert len(demand_rows) == 1
    assert demand_rows[0]['plant_count'] == 500
    assert demand_rows[0]['plant_count_with_reserve'] == 550
    legacy.cultivation_type = 'direct_sowing'
    assert compute_plan_requirement(legacy).value == Decimal('1000')
    assert compute_plan_expected_yield(legacy).kilograms == Decimal('250.0')
    legacy.cultivation_type = 'purchased_transplant'

    # Tabular project export includes row_plant_count=500.
    exported = build_project_dataset(project)['domains']['planting_plan']
    col_names = [col['key'] for col in exported['columns']]
    exported_rows = [dict(zip(col_names, row, strict=True)) for row in exported['rows']]
    exported_row = next(row for row in exported_rows if row['id'] == str(legacy.pk))
    assert exported_row['row_plant_count'] == 500

    # Season copy via API preserves row_plant_count=500 and exact plants_count=500.
    next_season_resp = client.post('/openfarmplanner/api/seasons/', {
        'start_date': (season.end_date + timedelta(days=1)).isoformat(),
        'end_date': (season.end_date + timedelta(days=365)).isoformat(),
    }, format='json')
    assert next_season_resp.status_code == 201, next_season_resp.content
    next_season_id = next_season_resp.json()['id']
    copy_resp = client.post(
        f'/openfarmplanner/api/seasons/{next_season_id}/copy-from/',
        {'source_season_id': season.pk}, format='json',
    )
    assert copy_resp.status_code == 200, copy_resp.content
    copied = PlantingPlan.objects.get(project=project, season_id=next_season_id)
    assert copied.row_plant_count == 500
    client.defaults['HTTP_X_SEASON_ID'] = str(next_season_id)
    assert client.get(f'{root}{copied.pk}/').json()['plants_count'] == 500
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)

    # Entering 30 m row length with adapted 17.9 cm in-row spacing keeps 500 plants.
    adapted = client.patch(f'{root}{legacy.pk}/', {
        'row_count': 3, 'row_length_m': '30', 'in_row_spacing_m': '0.179',
        'row_plant_count': 500, 'area_usage_sqm': '22.50',
    }, format='json')
    assert adapted.status_code == 200, adapted.content
    assert adapted.json()['plants_count'] == 500
    assert adapted.json()['in_row_spacing_m'] == '0.179'

    # Entering 700 plants (rows exceed 30 m bed at 15 cm) fails with limit 600 and saves nothing.
    too_many = client.patch(f'{root}{legacy.pk}/', {
        'row_count': 3, 'row_length_m': '35.10', 'in_row_spacing_m': None,
        'row_plant_count': 700,
    }, format='json')
    assert too_many.status_code == 400, too_many.content
    assert too_many.json()['field_errors']['row_plant_count'] == [
        {'code': 'row_plant_count_exceeds_bed', 'limit': 600},
    ]
    legacy.refresh_from_db()
    assert legacy.row_plant_count == 500 and legacy.in_row_spacing_m == Decimal('0.179')

    # Graphic placement with plant_limit=500 preserves 500; unplacing restores row_plant_count=500.
    reset_rows = client.patch(f'{root}{legacy.pk}/', {
        'row_count': 3, 'row_length_m': '25.05', 'in_row_spacing_m': None,
        'row_plant_count': 500, 'area_usage_sqm': '18.79',
    }, format='json')
    assert reset_rows.status_code == 200, reset_rows.content
    placed_layout = {
        'kind': 'rows', 'x_m': 0, 'y_m': 0, 'width_m': 0.75, 'length_m': 25.05,
        'direction': 'along_length', 'margin_width_m': 0.075, 'plant_limit': 500,
    }
    place_payload = {
        'layout': placed_layout, 'expected_updated_at': reset_rows.json()['updated_at'],
    }
    preview = client.post(f'{root}{legacy.pk}/layout-placement/', place_payload, format='json')
    assert preview.status_code == 200, preview.content
    assert preview.json()['before']['plants'] == 500
    assert preview.json()['after']['plants'] == 500
    placed = client.post(f'{root}{legacy.pk}/layout-placement/', {
        **place_payload, 'confirmed_allocation': preview.json()['after'],
    }, format='json')
    assert placed.status_code == 200, placed.content
    assert placed.json()['plants_count'] == 500
    assert placed.json()['layout']['plant_limit'] == 500

    remove_payload = {'layout': None, 'expected_updated_at': placed.json()['updated_at']}
    rm_preview = client.post(f'{root}{legacy.pk}/layout-placement/', remove_payload, format='json')
    assert rm_preview.status_code == 200, rm_preview.content
    assert rm_preview.json()['before']['plants'] == 500
    assert rm_preview.json()['after']['plants'] == 500
    unplaced = client.post(f'{root}{legacy.pk}/layout-placement/', {
        **remove_payload, 'confirmed_allocation': rm_preview.json()['after'],
    }, format='json')
    assert unplaced.status_code == 200, unplaced.content
    assert unplaced.json()['plants_count'] == 500
    assert unplaced.json()['row_plant_count'] == 500

    # Clearing row_plant_count returns to automatic calculation; clearing row_count clears it.
    cleared = client.patch(f'{root}{legacy.pk}/', {
        'row_count': 3, 'row_length_m': '30', 'row_plant_count': None,
    }, format='json')
    assert cleared.status_code == 200, cleared.content
    assert cleared.json()['plants_count'] == 600 and cleared.json()['row_plant_count'] is None

    # Orphan row_plant_count without row_count is rejected.
    no_rows = client.patch(f'{root}{legacy.pk}/', {'row_count': None}, format='json')
    assert no_rows.status_code == 200
    orphan = client.patch(f'{root}{legacy.pk}/', {'row_plant_count': 500}, format='json')
    assert orphan.status_code == 400 and 'row_plant_count' in orphan.json()

    # Without bed dimensions: no bed-length cap (700 on 35.10 m passes; 700 on 30 m fails rows).
    unmeasured_resp = client.post('/openfarmplanner/api/beds/', {
        'field': bed.field_id, 'name': 'Unmeasured',
    }, format='json')
    assert unmeasured_resp.status_code == 201, unmeasured_resp.content
    unmeasured_plan_resp = client.post(root, {
        'crop': crop.pk, 'bed': unmeasured_resp.json()['id'],
        'planting_date': today.isoformat(), 'cultivation_type': 'direct_sowing',
        'area_usage_sqm': '10.00',
    }, format='json')
    assert unmeasured_plan_resp.status_code == 201, unmeasured_plan_resp.content
    unmeasured_id = unmeasured_plan_resp.json()['id']
    ok = client.patch(f'{root}{unmeasured_id}/', {
        'row_count': 3, 'row_length_m': '35.10', 'row_plant_count': 700,
    }, format='json')
    assert ok.status_code == 200 and ok.json()['plants_count'] == 700
    bad = client.patch(f'{root}{unmeasured_id}/', {
        'row_count': 3, 'row_length_m': '30', 'row_plant_count': 700,
    }, format='json')
    assert bad.status_code == 400
    assert bad.json()['field_errors']['row_plant_count'] == [
        {'code': 'row_plant_count_exceeds_rows', 'limit': 600},
    ]


@pytest.mark.django_db
def test_deliberate_occupied_area_on_explicit_row_plans():
    """Deliberate area on explicit rows suppresses mismatch until row geometry changes (#3355)."""
    from farm.models import ParcelRotationGroup, ParcelRotationMember

    today = timezone.localdate()
    client, project, crop, bed = _inheritance_fixture('deliberate-row-area')
    season = Season.objects.create(
        project=project, start_date=today, end_date=today + timedelta(days=364),
    )
    client.defaults['HTTP_X_SEASON_ID'] = str(season.pk)
    _measured_bed(bed, '1.2', '20')
    crop.row_spacing_m = 0.30
    crop.distance_within_row_m = 0.30
    crop.save(update_fields=['row_spacing_m', 'distance_within_row_m'])
    root = '/openfarmplanner/api/planting-plans/'

    # Legacy mismatched row plan starts unmarked (False) and keeps its stored area.
    legacy = PlantingPlan.objects.create(
        project=project, season=season, crop=crop, bed=bed,
        planting_date=today, cultivation_type='direct_sowing',
        area_usage_sqm=Decimal('24.00'), row_count=2, row_length_m=Decimal('20.000'),
    )
    second_field = Field.objects.create(
        project=project, location=bed.field.location, name='Parcel B',
        length_m=20.0, width_m=1.2, area_sqm=24.0,
    )
    Bed.objects.create(
        project=project, field=second_field, name='Bed B1',
        length_m=20.0, width_m=1.2, area_sqm=24.0,
    )
    group = ParcelRotationGroup.objects.create(project=project, name='Group 1')
    ParcelRotationMember.objects.create(project=project, group=group, field=bed.field, position=0)
    ParcelRotationMember.objects.create(
        project=project, group=group, field=second_field, position=1,
    )
    assert client.get(f'{root}{legacy.pk}/').json()['row_area_is_explicit'] is False

    # Saving an unrelated edit in the table (repeating unchanged area) does not mark a legacy plan.
    table_notes = client.patch(f'{root}{legacy.pk}/', {
        'notes': 'Keep legacy notice', 'area_input_value': 24, 'area_input_unit': 'M2',
    }, format='json')
    assert table_notes.status_code == 200, table_notes.content
    assert table_notes.json()['row_area_is_explicit'] is False

    # One-click adjustment sets calculated area and keeps row_area_is_explicit False.
    adjusted = client.patch(f'{root}{legacy.pk}/', {
        'area_usage_sqm': '12.00', 'row_area_is_explicit': False,
    }, format='json')
    assert adjusted.status_code == 200, adjusted.content
    assert Decimal(adjusted.json()['area_usage_sqm']) == Decimal('12.00')
    assert adjusted.json()['row_area_is_explicit'] is False

    # Overwriting area to 15 in the row editor stores 15 and sets row_area_is_explicit=True.
    deliberate = client.patch(f'{root}{legacy.pk}/', {
        'row_count': 2, 'row_length_m': '20', 'in_row_spacing_m': None,
        'row_spacing_m': None, 'area_usage_sqm': '15.00', 'row_area_is_explicit': True,
    }, format='json')
    assert deliberate.status_code == 200, deliberate.content
    assert Decimal(deliberate.json()['area_usage_sqm']) == Decimal('15.00')
    assert deliberate.json()['row_area_is_explicit'] is True
    assert client.get(f'{root}{legacy.pk}/').json()['row_area_is_explicit'] is True

    # Changing only in-row spacing or row_plant_count keeps area and the deliberate mark.
    in_row_only = client.patch(f'{root}{legacy.pk}/', {
        'row_count': 2, 'row_length_m': '20', 'in_row_spacing_m': '0.25', 'row_spacing_m': None,
    }, format='json')
    assert in_row_only.status_code == 200, in_row_only.content
    assert Decimal(in_row_only.json()['area_usage_sqm']) == Decimal('15.00')
    assert in_row_only.json()['row_area_is_explicit'] is True

    fixed_count_only = client.patch(f'{root}{legacy.pk}/', {
        'row_plant_count': 120,
    }, format='json')
    assert fixed_count_only.status_code == 200, fixed_count_only.content
    assert Decimal(fixed_count_only.json()['area_usage_sqm']) == Decimal('15.00')
    assert fixed_count_only.json()['row_area_is_explicit'] is True

    # Changing row_count (area following rows) resets the mark; re-typing in same save marks again.
    rows_changed = client.patch(f'{root}{legacy.pk}/', {
        'row_count': 3, 'row_length_m': '20', 'area_usage_sqm': '18.00',
    }, format='json')
    assert rows_changed.status_code == 200, rows_changed.content
    assert rows_changed.json()['row_area_is_explicit'] is False

    both_changed = client.patch(f'{root}{legacy.pk}/', {
        'row_count': 2, 'row_length_m': '20', 'area_usage_sqm': '15.00',
        'row_area_is_explicit': True,
    }, format='json')
    assert both_changed.status_code == 200, both_changed.content
    assert both_changed.json()['row_area_is_explicit'] is True

    # Changing row_length_m resets the mark; typing area in the table sets it again.
    length_changed = client.patch(f'{root}{legacy.pk}/', {
        'row_length_m': '15', 'area_usage_sqm': '9.00',
    }, format='json')
    assert length_changed.status_code == 200, length_changed.content
    assert length_changed.json()['row_area_is_explicit'] is False

    table_area = client.patch(f'{root}{legacy.pk}/', {
        'area_input_value': 11, 'area_input_unit': 'M2',
    }, format='json')
    assert table_area.status_code == 200, table_area.content
    assert Decimal(table_area.json()['area_usage_sqm']) == Decimal('11.00')
    assert table_area.json()['row_area_is_explicit'] is True

    # Changing row_spacing_m resets the mark; direct API area PATCH sets it again.
    spacing_changed = client.patch(f'{root}{legacy.pk}/', {
        'row_spacing_m': '0.40', 'area_usage_sqm': '12.00',
    }, format='json')
    assert spacing_changed.status_code == 200, spacing_changed.content
    assert spacing_changed.json()['row_area_is_explicit'] is False

    direct_area = client.patch(f'{root}{legacy.pk}/', {'area_usage_sqm': '14.00'}, format='json')
    assert direct_area.status_code == 200, direct_area.content
    assert direct_area.json()['row_area_is_explicit'] is True

    # Tabular project export includes row_area_is_explicit=True.
    export = client.get('/openfarmplanner/api/project-tabular-export/').json()['domains']
    plan_cols = [col['key'] for col in export['planting_plan']['columns']]
    exported = dict(zip(plan_cols, export['planting_plan']['rows'][0], strict=True))
    assert exported['row_area_is_explicit'] is True

    # Season copy and parcel rotation copy preserve row_area_is_explicit=True.
    next_season_resp = client.post('/openfarmplanner/api/seasons/', {
        'start_date': (season.end_date + timedelta(days=1)).isoformat(),
        'end_date': (season.end_date + timedelta(days=365)).isoformat(),
    }, format='json')
    assert next_season_resp.status_code == 201, next_season_resp.content
    next_season_id = next_season_resp.json()['id']

    plain_copy = client.post(
        f'/openfarmplanner/api/seasons/{next_season_id}/copy-from/',
        {'source_season_id': season.pk, 'rotate_parcels': False}, format='json',
    )
    assert plain_copy.status_code == 200, plain_copy.content
    copied = PlantingPlan.objects.get(project=project, season_id=next_season_id)
    assert copied.row_area_is_explicit is True
    assert copied.area_usage_sqm == Decimal('14.00')

    third_season_resp = client.post('/openfarmplanner/api/seasons/', {
        'start_date': (season.end_date + timedelta(days=366)).isoformat(),
        'end_date': (season.end_date + timedelta(days=730)).isoformat(),
    }, format='json')
    assert third_season_resp.status_code == 201, third_season_resp.content
    third_season_id = third_season_resp.json()['id']
    rot_preview = client.get(
        f'/openfarmplanner/api/seasons/{third_season_id}/copy-preview/',
        {'source_season_id': next_season_id, 'rotate_parcels': True},
    )
    assert rot_preview.status_code == 200, rot_preview.content
    rot_copy = client.post(
        f'/openfarmplanner/api/seasons/{third_season_id}/copy-from/',
        {
            'source_season_id': next_season_id,
            'rotate_parcels': True,
            'parcel_rotation_fingerprint': rot_preview.json()['parcel_rotation']['fingerprint'],
        },
        format='json',
    )
    assert rot_copy.status_code == 200, rot_copy.content
    rotated = PlantingPlan.objects.get(project=project, season_id=third_season_id)
    assert rotated.row_area_is_explicit is True
    assert rotated.area_usage_sqm == Decimal('14.00')

    # Duplicating via POST preserves row_area_is_explicit=True.
    dup = client.post(root, {
        'crop': crop.pk, 'bed': bed.pk, 'planting_date': today.isoformat(),
        'cultivation_type': 'direct_sowing', 'area_usage_sqm': '6.00',
        'row_count': 1, 'row_length_m': '15', 'row_spacing_m': '0.40',
        'row_area_is_explicit': True,
    }, format='json')
    assert dup.status_code == 201, dup.content
    assert dup.json()['row_area_is_explicit'] is True

    # Placing in Graphic clears row_area_is_explicit; removing rows also clears it.
    placed_layout = {
        'kind': 'rows', 'x_m': 0, 'y_m': 0, 'width_m': 1.2, 'length_m': 10,
        'direction': 'along_length', 'margin_width_m': 0.2,
    }
    place_payload = {
        'layout': placed_layout, 'expected_updated_at': direct_area.json()['updated_at'],
    }
    place_preview = client.post(
        f'{root}{legacy.pk}/layout-placement/', place_payload, format='json',
    )
    assert place_preview.status_code == 200, place_preview.content
    placed = client.post(f'{root}{legacy.pk}/layout-placement/', {
        **place_payload, 'confirmed_allocation': place_preview.json()['after'],
    }, format='json')
    assert placed.status_code == 200, placed.content
    assert placed.json()['row_area_is_explicit'] is False

    dup_id = dup.json()['id']
    removed_rows = client.patch(f'{root}{dup_id}/', {'row_count': None}, format='json')
    assert removed_rows.status_code == 200, removed_rows.content
    assert removed_rows.json()['row_area_is_explicit'] is False




