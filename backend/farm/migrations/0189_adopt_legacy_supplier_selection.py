"""Adopt the retired legacy crop supplier as the seed-demand selection where unambiguous.

``Crop.supplier`` (the legacy "preferred supplier") and
``Crop.selected_seed_demand_supplier`` (the choice made in Seed demand) used to
be independent. The selection becomes the single authoritative choice (#1999).
A legacy value is copied into an unset selection only when the crop has an
offer from that same supplier in the crop's own project. Everything else is
left untouched: an explicit selection is never overwritten, no offer is
created, and a legacy value without a matching offer stays in place, so the
historical reference remains recoverable. The legacy column itself is kept.
"""

import django.db.models.deletion
from django.db import migrations, models
from django.db.models import Exists, F, OuterRef


def adopt_legacy_supplier_selection(
    crop_model: type[models.Model],
    offer_model: type[models.Model],
    project_id: int | None = None,
) -> list[int]:
    """Copy unambiguous legacy suppliers into unset selections; return the changed crop IDs.

    Also used by the local acceptance fixture to demonstrate the migration on
    synthetic rows, which is why it takes the models as parameters.
    """
    matching_offer = offer_model._base_manager.filter(
        crop_id=OuterRef('pk'), supplier_id=OuterRef('supplier_id'),
    )
    candidates = crop_model._base_manager.filter(
        supplier__isnull=False,
        selected_seed_demand_supplier__isnull=True,
        supplier__project_id=F('project_id'),
    ).filter(Exists(matching_offer))
    if project_id is not None:
        candidates = candidates.filter(project_id=project_id)
    crop_ids = list(candidates.values_list('pk', flat=True))
    if crop_ids:
        crop_model._base_manager.filter(
            pk__in=crop_ids, selected_seed_demand_supplier__isnull=True,
        ).update(selected_seed_demand_supplier_id=F('supplier_id'))
    return crop_ids


def forwards(apps, schema_editor) -> None:
    adopt_legacy_supplier_selection(
        apps.get_model('farm', 'Crop'), apps.get_model('farm', 'CropSupplierData'),
    )


class Migration(migrations.Migration):

    dependencies = [
        ("farm", "0188_distinguish_planning_removal"),
    ]

    operations = [
        migrations.AlterField(
            model_name="crop",
            name="selected_seed_demand_supplier",
            field=models.ForeignKey(
                blank=True,
                help_text="The crop's single authoritative supplier choice: drives seed-demand calculations, offer ordering and the exported supplier name.",
                null=True,
                on_delete=django.db.models.deletion.SET_NULL,
                related_name="seed_demand_crops",
                to="farm.supplier",
            ),
        ),
        migrations.AlterField(
            model_name="crop",
            name="supplier",
            field=models.ForeignKey(
                blank=True,
                help_text="Retired legacy supplier reference. Kept for old files and API clients, legacy duplicate matching and the product URL domain check; never read as a preference (see selected_seed_demand_supplier).",
                null=True,
                on_delete=django.db.models.deletion.SET_NULL,
                related_name="crops",
                to="farm.supplier",
            ),
        ),
        # Reversing keeps the adopted selections: they are valid choices, and
        # telling them apart from selections users made since is impossible.
        migrations.RunPython(forwards, migrations.RunPython.noop),
    ]
