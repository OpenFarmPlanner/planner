"""Expand the global PlantFamily catalogue to all accepted vascular plant families.

Populates all 496 accepted vascular plant families (angiosperms, gymnosperms,
ferns, and lycophytes) from the pinned CC0 World Flora Online Plant List
June 2026 (2026-06, DOI 10.5281/zenodo.20782718) snapshot in
``backend/crops/data/vascular_plant_families.json``, together with missing
attested translations for existing and newly added families.

Existing ``PlantFamily`` rows, rotation defaults, crop assignments, and
existing ``PlantFamilyTranslation`` labels stay untouched. Reversing removes
only newly added families that have no crop, library, or companion references.
"""

from django.db import migrations


def expand_plant_families(apps, schema_editor):
    from crops.plant_families import sync_vascular_plant_families

    sync_vascular_plant_families(
        apps.get_model('crops', 'PlantFamily'),
        apps.get_model('crops', 'PlantFamilyTranslation'),
    )


def revert_expanded_plant_families(apps, schema_editor):
    from crops.plant_families import remove_unreferenced_expanded_plant_families

    remove_unreferenced_expanded_plant_families(apps)


class Migration(migrations.Migration):

    dependencies = [
        ('crops', '0022_crop_species_eppo_code'),
    ]

    operations = [
        migrations.RunPython(expand_plant_families, revert_expanded_plant_families),
    ]
