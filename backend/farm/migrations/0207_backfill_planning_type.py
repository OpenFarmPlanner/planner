"""Backfill the planning types from the effective legacy life cycle (#2395).

Before #2395 a plan was perennial exactly when its crop's effective
``life_cycle`` was ``perennial``: the crop's own value, otherwise (for a Sorte
linked to a crop species) the value of the project's general Kultur of that
species, the active varietyless row with the lowest primary key. Annual,
legacy biennial and unknown life cycles planned a single cycle.

- ``PlantingPlan.planning_type`` stores that effective result per plan.
- ``Crop.planning_type`` and ``PublicCrop.recommended_planning_type`` copy each
  row's *own* value (perennial -> perennial, annual/biennial -> single_cycle,
  blank stays blank), so a Sorte that inherited its life cycle keeps
  inheriting its planning type and every effective default stays the same.

``life_cycle`` itself is left untouched: it remains botanical information.
"""

from django.db import migrations
from django.db.models import Q

PERENNIAL = 'perennial'
SINGLE_CYCLE = 'single_cycle'
BATCH_SIZE = 500


def planning_type_for_life_cycle(life_cycle: str | None) -> str:
    value = (life_cycle or '').strip()
    if value == PERENNIAL:
        return PERENNIAL
    return SINGLE_CYCLE if value else ''


def backfill_crop_defaults(apps, schema_editor) -> None:
    targets = (('Crop', 'planning_type'), ('PublicCrop', 'recommended_planning_type'))
    for model_name, field in targets:
        model = apps.get_model('farm', model_name)
        for life_cycle, planning_type in ((PERENNIAL, PERENNIAL), ('annual', SINGLE_CYCLE),
                                          ('biennial', SINGLE_CYCLE)):
            model.objects.filter(life_cycle=life_cycle).update(**{field: planning_type})


def _general_life_cycles(Crop) -> dict[tuple[int, int], str]:
    """The life cycle of each project's general Kultur per crop species."""
    general_rows = (
        Crop.objects
        .filter(
            Q(variety_normalized__isnull=True) | Q(variety_normalized=''),
            crop_species__isnull=False, deleted_at__isnull=True,
        )
        .order_by('-pk')
        .values_list('project_id', 'crop_species_id', 'life_cycle')
    )
    # Descending, so the lowest primary key is the one left standing.
    return {
        (project_id, species_id): life_cycle
        for project_id, species_id, life_cycle in general_rows
    }


def _effective_life_cycle(crop: dict, general: dict[tuple[int, int], str]) -> str:
    own = (crop['life_cycle'] or '').strip()
    if own:
        return own
    if not (crop['variety'] or '').strip() or crop['crop_species_id'] is None:
        return own
    return (general.get((crop['project_id'], crop['crop_species_id'])) or '').strip()


def backfill_plan_types(apps, schema_editor) -> None:
    Crop = apps.get_model('farm', 'Crop')
    PlantingPlan = apps.get_model('farm', 'PlantingPlan')
    general = _general_life_cycles(Crop)
    perennial_crop_ids = [
        crop['id']
        for crop in Crop.objects
        .values('id', 'project_id', 'crop_species_id', 'variety', 'life_cycle')
        .iterator(chunk_size=BATCH_SIZE)
        if _effective_life_cycle(crop, general) == PERENNIAL
    ]
    for start in range(0, len(perennial_crop_ids), BATCH_SIZE):
        PlantingPlan.objects.filter(
            crop_id__in=perennial_crop_ids[start:start + BATCH_SIZE],
        ).update(planning_type=PERENNIAL)


def reset_planning_types(apps, schema_editor) -> None:
    apps.get_model('farm', 'Crop').objects.update(planning_type='')
    apps.get_model('farm', 'PublicCrop').objects.update(recommended_planning_type='')
    apps.get_model('farm', 'PlantingPlan').objects.update(planning_type=SINGLE_CYCLE)


class Migration(migrations.Migration):

    dependencies = [
        ('farm', '0206_planning_type'),
    ]

    operations = [
        migrations.RunPython(backfill_crop_defaults, reset_planning_types),
        migrations.RunPython(backfill_plan_types, migrations.RunPython.noop),
    ]
