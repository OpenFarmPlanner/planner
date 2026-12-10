"""Private crop inheritance and public-source attribution for spreadsheet interchange."""

from django.db import models
from django.db.models import F, OuterRef, Subquery, Value
from django.db.models.functions import Cast, Coalesce, Concat, JSONObject

from config.frontend_urls import build_public_frontend_url
from crops.services import visible_public_crop_species_query
from farm.models import Crop, PublicCrop
from farm.services.crop_inheritance import GENERAL_CROP_ROW_Q

CROP_RELATION_COLUMNS = (
    {"key": "general_crop_id", "type": "id", "target": "crop"},
    {"key": "eppo_code", "type": "string", "target": None},
    {"key": "origin_attribution", "type": "json", "target": None},
    {"key": "linked_source_attribution", "type": "json", "target": None},
)


def with_crop_export_relations(queryset):
    # Match find_general_crop: the lowest live general row in the same project and species.
    general = Crop.objects.filter(
        GENERAL_CROP_ROW_Q, project_id=OuterRef("project_id"),
        crop_species_id=OuterRef("crop_species_id"),
    ).order_by("pk")
    public_source = PublicCrop.objects.filter(
        visible_public_crop_species_query(),
        status=PublicCrop.STATUS_PUBLISHED,
    ).annotate(
        attribution=JSONObject(
            id=Cast("pk", models.CharField()), title=F("name"), variety=F("variety"),
            # PublicCrop.created_by_label uses only this explicitly public name.
            author=Coalesce(F("created_by__public_profile__public_display_name"), Value("")),
            url=Concat(Value(build_public_frontend_url("/app/crop-library") + "?cropId="),
                       Cast("pk", models.CharField())),
            license=Value("CC BY-SA 4.0"),
            license_url=Value("https://creativecommons.org/licenses/by-sa/4.0/"),
        ),
    )
    def attribution(reference: str):
        return Subquery(public_source.filter(pk=OuterRef(reference)).values("attribution")[:1])

    return queryset.annotate(
        general_crop_id=models.Case(
            models.When(~GENERAL_CROP_ROW_Q, then=Subquery(general.values("pk")[:1])),
            default=None,
        ),
        eppo_code=Coalesce(F("crop_species__eppo_code"), Value("")),
        origin_attribution=attribution("derived_from_public_crop_id"),
        linked_source_attribution=attribution("source_public_crop_id"),
    )
