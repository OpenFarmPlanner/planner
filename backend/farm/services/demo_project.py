from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any
from uuid import NAMESPACE_URL, uuid5

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone
from django.utils.crypto import get_random_string
from django.utils.text import slugify

from accounts.models import UserProjectSettings
from config.languages import normalize_language_tag, resolve_request_language
from crops.models import CropSpecies
from crops.services import find_species_by_common_name, find_species_by_own_name
from farm.germination import GERMINATION_FIELDS
from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    Crop,
    CropLoss,
    CropSupplierData,
    CropTaskTemplate,
    EntityRevision,
    Field,
    FieldLayout,
    GrowingAreaGeometryVersion,
    HarvestAllocation,
    HarvestRecord,
    Location,
    ParcelRotationGroup,
    PlantingPlan,
    Project,
    ProjectMembership,
    PublicCrop,
    Season,
    SeedPackage,
    Supplier,
    Task,
)
from farm.models.crop_losses import CropLossCause, CropLossType, CropLossUnit
from farm.models.crops import get_crop_field_value, set_crop_field_value
from farm.models.harvests import HarvestConversionSource, HarvestUnit
from farm.services.crop_companions import library_companions
from farm.services.crop_inheritance import CROP_STORED_INHERITABLE_FIELDS, build_general_crop_index
from farm.services.data_ceilings import ensure_project_capacity
from farm.services.demo_features import (
    FEATURE_TEXT,
    populate_demo_crop_features,
    populate_demo_tasks,
)
from farm.services.growing_area_geometry import (
    batched_initial_versions,
    geometry_creation_season,
)
from farm.services.plan_free_seeding import seeding_before_plans
from farm.services.plant_count import effective_in_row_spacing_m, effective_row_spacing_m
from farm.services.plant_layouts import LAYOUT_ROWS, generate_rows
from farm.services.project_users import get_or_create_project_user
from farm.services.seasons import assign_unassigned_planting_plans, get_or_create_season_for_date
from farm.services.timing_windows import load_timing_window_index

User = get_user_model()

DEMO_PROJECT_NAME = 'Solawi Sonnenacker'
DEMO_PROJECT_SLUG = 'solawi-sonnenacker'
DEMO_PROJECT_DESCRIPTION = 'Pers\u00f6nliches Demo-Projekt mit realistischen Beispieldaten.'
DEMO_PROJECT_NAME_EN = 'Sunny Acre CSA'
DEMO_PROJECT_DESCRIPTION_EN = 'Personal demo project with realistic sample data.'
DEMO_SCREENSHOT_PROJECT_DESCRIPTION = 'Reproduzierbares Demo-Projekt f\u00fcr Produkt-Screenshots.'
DEMO_SCREENSHOT_PROJECT_DESCRIPTION_EN = 'Reproducible demo project for product screenshots.'
DEMO_LANGUAGE_DEFAULT = 'de'
# Incomplete templates fall back as a whole, never one string at a time.
DEMO_LANGUAGE_FALLBACK = 'en'
DEMO_USER_EMAIL = 'demo-openfarmplanner@example.local'
DEMO_USERNAME = 'openfarmplanner-demo'
DEMO_PASSWORD = 'OpenFarmPlannerDemo2026!'

DEMO_PROJECT_NAMES = {
    'de': DEMO_PROJECT_NAME,
    'en': DEMO_PROJECT_NAME_EN,
    'fr': 'AMAP du Champ ensoleillé',
    'es': 'Huerta comunitaria Soleada',
}
DEMO_PERSONAL_PROJECT_DESCRIPTIONS = {
    'de': DEMO_PROJECT_DESCRIPTION,
    'en': DEMO_PROJECT_DESCRIPTION_EN,
    'fr': 'Projet de démonstration personnel avec des exemples de données réalistes.',
    'es': 'Proyecto de demostración personal con datos de ejemplo realistas.',
}
DEMO_SCREENSHOT_PROJECT_DESCRIPTIONS = {
    'de': DEMO_SCREENSHOT_PROJECT_DESCRIPTION,
    'en': DEMO_SCREENSHOT_PROJECT_DESCRIPTION_EN,
    'fr': "Projet de démonstration reproductible pour les captures d'écran du produit.",
    'es': 'Proyecto de demostración reproducible para las capturas de pantalla del producto.',
}
DEMO_PROJECT_DESCRIPTIONS = frozenset({
    *DEMO_PERSONAL_PROJECT_DESCRIPTIONS.values(),
    *DEMO_SCREENSHOT_PROJECT_DESCRIPTIONS.values(),
})

BULK_BED_EXAMPLE_NOTES = {
    'de': 'Am Ende der Parzelle ist Platz für eine Vorschau unter „Mehrere Beete anlegen“.',
    'en': 'There is room at the end of this parcel to try “Add multiple beds”.',
    'fr': 'Il reste de la place en bout de parcelle pour essayer « Ajouter plusieurs planches ».',
    'es': 'Queda espacio al final de la parcela para probar «Añadir varios bancales».',
    'it': 'In fondo all’appezzamento c’è spazio per provare «Aggiungi più aiuole».',
    'pt': 'Há espaço no fundo da parcela para experimentar «Adicionar vários canteiros».',
    'nl': 'Aan het einde van het perceel is ruimte om ‘Meerdere bedden toevoegen’ te proberen.',
}

DEMO_ROTATION_GROUP_NAMES = {
    'de': 'Hofgarten Nord–Süd',
    'en': 'Farm Garden North–South',
    'fr': 'Jardin de la ferme Nord–Sud',
    'es': 'Huerta de la granja Norte–Sur',
    'it': 'Orto della fattoria Nord–Sud',
    'pt': 'Horta da quinta Norte–Sul',
    'nl': 'Boerderijtuin Noord–Zuid',
}

# The demo's plans reach this many seasons back from the current one.
DEMO_PAST_SEASONS = 3

# Dated growing-area geometry (#1634): one bed widened between seasons under
# the same identity, one retired from the next season; both keep their plans.
GEOMETRY_DEMO_BEDS = {
    'de': ('Erweitertes Beet', 'Entferntes Beet'),
    'en': ('Widened bed', 'Removed bed'),
    'fr': ('Planche élargie', 'Planche retirée'),
    'es': ('Bancal ampliado', 'Bancal retirado'),
    'it': ('Aiuola allargata', 'Aiuola rimossa'),
    'pt': ('Canteiro alargado', 'Canteiro retirado'),
    'nl': ('Verbreed bed', 'Verwijderd bed'),
}

GEOMETRY_DEMO_NOTES = {
    'de': (
        'Seit dieser Saison 1,5 statt 1 m breit: 15 statt 10 m². '
        'Für die Erbsen der Vorsaison behält das Beet seine 10 m².',
        'Ab der nächsten Saison entfernt. Die Erbsen der Vorsaison bleiben erhalten.',
    ),
    'en': (
        'Since this season 1.5 instead of 1 m wide: 15 instead of 10 m². '
        'For last season’s peas the bed keeps its 10 m².',
        'Removed from next season. Last season’s peas are kept.',
    ),
    'fr': (
        'Depuis cette saison, 1,5 m de large au lieu de 1 m : 15 m² au lieu de 10. '
        'Pour les pois de la saison précédente, la planche garde ses 10 m².',
        'Retirée à partir de la saison prochaine. '
        'Les pois de la saison précédente sont conservés.',
    ),
    'es': (
        'Desde esta temporada mide 1,5 m de ancho en lugar de 1 m: 15 m² en lugar de 10. '
        'Para los guisantes de la temporada anterior, el bancal conserva sus 10 m².',
        'Retirado a partir de la próxima temporada. '
        'Los guisantes de la temporada anterior se conservan.',
    ),
    'it': (
        'Da questa stagione è largo 1,5 m invece di 1 m: 15 m² invece di 10. '
        'Per i piselli della stagione precedente l’aiuola mantiene i suoi 10 m².',
        'Dismessa dalla prossima stagione. I piselli della stagione precedente restano.',
    ),
    'pt': (
        'Desde esta época tem 1,5 m de largura em vez de 1 m: 15 m² em vez de 10. '
        'Para as ervilhas da época anterior, o canteiro mantém os seus 10 m².',
        'Desativado a partir da próxima época. As ervilhas da época anterior mantêm-se.',
    ),
    'nl': (
        'Sinds dit seizoen 1,5 in plaats van 1 m breed: 15 in plaats van 10 m². '
        'Voor de erwten van vorig seizoen houdt het bed zijn 10 m².',
        'Vanaf volgend seizoen buiten gebruik. De erwten van vorig seizoen blijven bewaard.',
    ),
}

DEMO_ORCHARD_CROP_NAMES = {
    'de': 'Apfel',
    'en': 'Apple',
    'fr': 'Pommier',
    'es': 'Manzano',
    'it': 'Melo',
    'pt': 'Macieira',
    'nl': 'Appelboom',
}

# These demo crops link only to a species that carries their name itself.
# "Kopfsalat" is also a synonym of the broad species "Salat", which the demo
# must never use (#2763).
OWN_NAME_SPECIES_CROP_KEYS = ('kopfsalat', 'pfluecksalat')

DEMO_TEXT = {
    'de': {
        'locations': {
            'hofgarten': ('Hofgarten', 'Gesch\u00fctzte Fl\u00e4chen nahe Waschplatz und Jungpflanzenhaus.'),
            'bachacker': ('Acker am Bach', 'Freilandfl\u00e4che f\u00fcr Wurzelgem\u00fcse und Kohlkulturen.'),
            'lindenhof': (
                'Pachtacker Lindenhof',
                'Zugepachtete Fl\u00e4che f\u00fcr Kartoffeln, Kohl, H\u00fclsenfr\u00fcchte und Lauch.',
            ),
        },
        'fields': {
            'fruehbeete': 'Fr\u00fchbeete Nord',
            'tunnel': 'Folientunnel S\u00fcd',
            'wurzel': 'Wurzelgem\u00fcse',
            'kohl': 'Kohlquartier',
            'schlag-nord': 'Schlag Nord',
            'schlag-sued': 'Schlag S\u00fcd',
        },
        'beds': {
            'salat-1': 'Salat 1',
            'salat-2': 'Salat 2',
            'kraeuter': 'Kr\u00e4uter & Mangold',
            'tomate-1': 'Tomatenreihe 1',
            'tomate-2': 'Tomatenreihe 2',
            'gurke': 'Gurkenreihe',
            'karotte-1': 'Karotten 1',
            'karotte-2': 'Karotten 2',
            'rote-bete': 'Rote Bete',
            'kohlrabi': 'Kohlrabi',
            'zucchini': 'Zucchini',
            'reserve': 'Gr\u00fcnd\u00fcngung Reserve',
            'kartoffel-1': 'Kartoffeln 1',
            'kartoffel-2': 'Kartoffeln 2',
            'brokkoli': 'Brokkoli',
            'kohlbeet': 'Kohlbeet',
            'bohnen': 'Bohnen',
            'lauch': 'Knoblauch & Lauch',
            'mais': 'Zuckermais',
            'kuerbis': 'K\u00fcrbisbeet',
        },
        'crops': {
            'karotte': ('Karotte', 'Nantaise 2', 'Apiaceae'),
            'kopfsalat': ('Kopfsalat', 'Maikönig', 'Asteraceae'),
            'pfluecksalat': ('Pflücksalat', 'Lollo Bionda', 'Asteraceae'),
            'tomate': ('Tomate', 'Ruthje', 'Solanaceae'),
            'gurke': ('Gurke', 'Tanja', 'Cucurbitaceae'),
            'mangold': ('Mangold', 'Bright Lights', 'Amaranthaceae'),
            'rote-bete': ('Rote Bete', 'Robuschka', 'Amaranthaceae'),
            'kohlrabi': ('Kohlrabi', 'Azur Star', 'Brassicaceae'),
            'zucchini': ('Zucchini', 'Costata Romanesco', 'Cucurbitaceae'),
            'kartoffel': ('Kartoffel', '', 'Solanaceae'),
            'erbse': ('Erbse', '', 'Fabaceae'),
            'buschbohne': ('Buschbohne', '', 'Fabaceae'),
            'knoblauch': ('Knoblauch', '', 'Amaryllidaceae'),
            'lauch': ('Lauch', '', 'Amaryllidaceae'),
            'brokkoli': ('Brokkoli', '', 'Brassicaceae'),
            'senf': ('Senf', '', 'Brassicaceae'),
            'zuckermais': ('Zuckermais', '', 'Poaceae'),
            'phacelia': ('Phacelia', '', 'Boraginaceae'),
            # Rosaceae is not in the curated family list yet.
            'erdbeere': ('Erdbeere', '', None),
            'rhabarber': ('Rhabarber', '', 'Polygonaceae'),
        },
        'plan_notes': {
            'salat_frueh': 'Fr\u00fcher Satz f\u00fcr die erste Abo-Kiste.',
            'tomate': 'Stabtomaten nach Jungpflanzenanzucht.',
            'salat_herbst': 'Herbstsatz nach der Sommerpause.',
            'tomate_akzeptiert': (
                'Tomate nach Tomate bewusst akzeptiert: Im Tunnel stehen jedes Jahr Tomaten, '
                'drei Reihen reichen f\u00fcr die Anbaupause nicht. Boden mit reifem Kompost aufgefrischt.'
            ),
        },
        'bed_notes': {
            'karotte-2': 'Diese Saison neu angelegt, noch keine Vorbelegung erfasst.',
        },
    },
    'en': {
        'locations': {
            'hofgarten': ('Farm Garden', 'Sheltered beds near the wash station and propagation house.'),
            'bachacker': ('Creekside Field', 'Open field for root vegetables and brassicas.'),
            'lindenhof': (
                'Linden Farm Lease',
                'Leased field for potatoes, brassicas, legumes and alliums.',
            ),
        },
        'fields': {
            'fruehbeete': 'North Early Beds',
            'tunnel': 'South Polytunnel',
            'wurzel': 'Root Vegetables',
            'kohl': 'Brassica Block',
            'schlag-nord': 'North Plot',
            'schlag-sued': 'South Plot',
        },
        'beds': {
            'salat-1': 'Lettuce 1',
            'salat-2': 'Lettuce 2',
            'kraeuter': 'Herbs & Chard',
            'tomate-1': 'Tomato Row 1',
            'tomate-2': 'Tomato Row 2',
            'gurke': 'Cucumber Row',
            'karotte-1': 'Carrots 1',
            'karotte-2': 'Carrots 2',
            'rote-bete': 'Beetroot',
            'kohlrabi': 'Kohlrabi',
            'zucchini': 'Zucchini',
            'reserve': 'Green Manure Reserve',
            'kartoffel-1': 'Potatoes 1',
            'kartoffel-2': 'Potatoes 2',
            'brokkoli': 'Broccoli',
            'kohlbeet': 'Cabbage Bed',
            'bohnen': 'Beans',
            'lauch': 'Garlic & Leek',
            'mais': 'Sweetcorn',
            'kuerbis': 'Squash Bed',
        },
        'crops': {
            'karotte': ('Carrot', 'Nantaise 2', 'Apiaceae'),
            'kopfsalat': ('Butterhead lettuce', 'May King', 'Asteraceae'),
            'pfluecksalat': ('Leaf lettuce', 'Lollo Bionda', 'Asteraceae'),
            'tomate': ('Tomato', 'Ruthje', 'Solanaceae'),
            'gurke': ('Cucumber', 'Tanja', 'Cucurbitaceae'),
            'mangold': ('Chard', 'Bright Lights', 'Amaranthaceae'),
            'rote-bete': ('Beetroot', 'Robuschka', 'Amaranthaceae'),
            'kohlrabi': ('Kohlrabi', 'Azur Star', 'Brassicaceae'),
            'zucchini': ('Zucchini', 'Costata Romanesco', 'Cucurbitaceae'),
            'kartoffel': ('Potato', '', 'Solanaceae'),
            'erbse': ('Pea', '', 'Fabaceae'),
            'buschbohne': ('Bush bean', '', 'Fabaceae'),
            'knoblauch': ('Garlic', '', 'Amaryllidaceae'),
            'lauch': ('Leek', '', 'Amaryllidaceae'),
            'brokkoli': ('Broccoli', '', 'Brassicaceae'),
            'senf': ('Mustard', '', 'Brassicaceae'),
            'zuckermais': ('Sweetcorn', '', 'Poaceae'),
            'phacelia': ('Phacelia', '', 'Boraginaceae'),
            'erdbeere': ('Strawberry', '', None),
            'rhabarber': ('Rhubarb', '', 'Polygonaceae'),
        },
        'plan_notes': {
            'salat_frueh': 'Early succession for the first CSA box.',
            'tomate': 'Stake tomatoes after propagation.',
            'salat_herbst': 'Autumn succession after the summer break.',
            'tomate_akzeptiert': (
                'Tomato after tomato accepted on purpose: the tunnel grows tomatoes every year and '
                'three rows are not enough for the rotation break. Soil refreshed with mature compost.'
            ),
        },
        'bed_notes': {
            'karotte-2': 'Newly established this season, no previous crops recorded yet.',
        },
    },
    'fr': {
        'locations': {
            'hofgarten': (
                'Jardin de la ferme',
                'Planches abritées près du poste de lavage et de la pépinière.',
            ),
            'bachacker': (
                'Champ du ruisseau',
                'Parcelle de plein champ pour les légumes-racines et les choux.',
            ),
            'lindenhof': (
                'Parcelle louée de Lindenhof',
                'Parcelle louée pour les pommes de terre, choux, légumineuses et alliacées.',
            ),
        },
        'fields': {
            'fruehbeete': 'Planches précoces nord',
            'tunnel': 'Tunnel sud',
            'wurzel': 'Légumes-racines',
            'kohl': 'Carré des choux',
            'schlag-nord': 'Parcelle nord',
            'schlag-sued': 'Parcelle sud',
        },
        'beds': {
            'salat-1': 'Laitues 1', 'salat-2': 'Laitues 2',
            'kraeuter': 'Aromatiques et blettes',
            'tomate-1': 'Rang de tomates 1', 'tomate-2': 'Rang de tomates 2',
            'gurke': 'Rang de concombres',
            'karotte-1': 'Carottes 1', 'karotte-2': 'Carottes 2',
            'rote-bete': 'Betteraves', 'kohlrabi': 'Choux-raves', 'zucchini': 'Courgettes',
            'reserve': 'Réserve pour engrais vert',
            'kartoffel-1': 'Pommes de terre 1', 'kartoffel-2': 'Pommes de terre 2',
            'brokkoli': 'Brocolis', 'kohlbeet': 'Planche de choux', 'bohnen': 'Haricots',
            'lauch': 'Ail et poireaux', 'mais': 'Maïs doux', 'kuerbis': 'Planche de courges',
        },
        'crops': {
            'karotte': ('Carotte', 'Nantaise 2', 'Apiaceae'),
            'kopfsalat': ('Laitue beurre', 'May King', 'Asteraceae'),
            'pfluecksalat': ('Laitue à couper', 'Lollo Bionda', 'Asteraceae'),
            'tomate': ('Tomate', 'Ruthje', 'Solanaceae'),
            'gurke': ('Concombre', 'Tanja', 'Cucurbitaceae'),
            'mangold': ('Blette', 'Bright Lights', 'Amaranthaceae'),
            'rote-bete': ('Betterave', 'Robuschka', 'Amaranthaceae'),
            'kohlrabi': ('Chou-rave', 'Azur Star', 'Brassicaceae'),
            'zucchini': ('Courgette', 'Costata Romanesco', 'Cucurbitaceae'),
            'kartoffel': ('Pomme de terre', '', 'Solanaceae'),
            'erbse': ('Pois', '', 'Fabaceae'),
            'buschbohne': ('Haricot nain', '', 'Fabaceae'),
            'knoblauch': ('Ail', '', 'Amaryllidaceae'),
            'lauch': ('Poireau', '', 'Amaryllidaceae'),
            'brokkoli': ('Brocoli', '', 'Brassicaceae'),
            'senf': ('Moutarde', '', 'Brassicaceae'),
            'zuckermais': ('Maïs doux', '', 'Poaceae'),
            'phacelia': ('Phacélie', '', 'Boraginaceae'),
            'erdbeere': ('Fraise', '', None),
            'rhabarber': ('Rhubarbe', '', 'Polygonaceae'),
        },
        'plan_notes': {
            'salat_frueh': "Série précoce pour le premier panier de l'AMAP.",
            'tomate': 'Tomates tuteurées après élevage des plants.',
            'salat_herbst': "Série d'automne après la pause estivale.",
            'tomate_akzeptiert': (
                'Tomate après tomate acceptée volontairement : le tunnel accueille des tomates '
                'chaque année et trois rangs ne suffisent pas à respecter le délai de retour. '
                'Sol enrichi avec du compost mûr.'
            ),
        },
        'bed_notes': {
            'karotte-2': 'Planche créée cette saison, aucune culture précédente enregistrée.',
        },
    },
    'es': {
        'locations': {
            'hofgarten': (
                'Huerto de la finca',
                'Bancales protegidos cerca de la zona de lavado y del semillero.',
            ),
            'bachacker': (
                'Campo del arroyo',
                'Parcela al aire libre para hortalizas de raíz y coles.',
            ),
            'lindenhof': (
                'Parcela arrendada de Lindenhof',
                'Parcela arrendada para patatas, coles, leguminosas y aliáceas.',
            ),
        },
        'fields': {
            'fruehbeete': 'Bancales tempranos norte',
            'tunnel': 'Túnel sur',
            'wurzel': 'Hortalizas de raíz',
            'kohl': 'Sector de coles',
            'schlag-nord': 'Parcela norte',
            'schlag-sued': 'Parcela sur',
        },
        'beds': {
            'salat-1': 'Lechugas 1', 'salat-2': 'Lechugas 2',
            'kraeuter': 'Aromáticas y acelgas',
            'tomate-1': 'Hilera de tomates 1', 'tomate-2': 'Hilera de tomates 2',
            'gurke': 'Hilera de pepinos',
            'karotte-1': 'Zanahorias 1', 'karotte-2': 'Zanahorias 2',
            'rote-bete': 'Remolachas', 'kohlrabi': 'Colirrábanos', 'zucchini': 'Calabacines',
            'reserve': 'Reserva para abono verde',
            'kartoffel-1': 'Patatas 1', 'kartoffel-2': 'Patatas 2',
            'brokkoli': 'Brócoli', 'kohlbeet': 'Bancal de coles', 'bohnen': 'Judías',
            'lauch': 'Ajos y puerros', 'mais': 'Maíz dulce', 'kuerbis': 'Bancal de calabazas',
        },
        'crops': {
            'karotte': ('Zanahoria', 'Nantaise 2', 'Apiaceae'),
            'kopfsalat': ('Lechuga mantecosa', 'May King', 'Asteraceae'),
            'pfluecksalat': ('Lechuga de hoja', 'Lollo Bionda', 'Asteraceae'),
            'tomate': ('Tomate', 'Ruthje', 'Solanaceae'),
            'gurke': ('Pepino', 'Tanja', 'Cucurbitaceae'),
            'mangold': ('Acelga', 'Bright Lights', 'Amaranthaceae'),
            'rote-bete': ('Remolacha', 'Robuschka', 'Amaranthaceae'),
            'kohlrabi': ('Colirrábano', 'Azur Star', 'Brassicaceae'),
            'zucchini': ('Calabacín', 'Costata Romanesco', 'Cucurbitaceae'),
            'kartoffel': ('Patata', '', 'Solanaceae'),
            'erbse': ('Guisante', '', 'Fabaceae'),
            'buschbohne': ('Judía enana', '', 'Fabaceae'),
            'knoblauch': ('Ajo', '', 'Amaryllidaceae'),
            'lauch': ('Puerro', '', 'Amaryllidaceae'),
            'brokkoli': ('Brócoli', '', 'Brassicaceae'),
            'senf': ('Mostaza', '', 'Brassicaceae'),
            'zuckermais': ('Maíz dulce', '', 'Poaceae'),
            'phacelia': ('Facelia', '', 'Boraginaceae'),
            'erdbeere': ('Fresa', '', None),
            'rhabarber': ('Ruibarbo', '', 'Polygonaceae'),
        },
        'plan_notes': {
            'salat_frueh': 'Serie temprana para la primera cesta de la huerta comunitaria.',
            'tomate': 'Tomates entutorados tras la producción de plantel.',
            'salat_herbst': 'Serie de otoño tras la pausa de verano.',
            'tomate_akzeptiert': (
                'Tomate después de tomate aceptado deliberadamente: el túnel tiene tomates cada '
                'año y tres hileras no bastan para respetar la pausa de rotación. '
                'Suelo enriquecido con compost maduro.'
            ),
        },
        'bed_notes': {
            'karotte-2': 'Bancal creado esta temporada, sin cultivos anteriores registrados.',
        },
    },
}


@dataclass(frozen=True)
class DemoProjectResult:
    project: Project
    user: Any
    created_project: bool
    created_user: bool


@dataclass(frozen=True)
class CropSpec:
    key: str
    name: str
    variety: str
    color: str
    cultivation_types: list[str]
    growth_days: int | None
    harvest_days: int | None
    propagation_days: int | None
    # Botanical name of a crops.PlantFamily (language-independent key).
    crop_family: str | None
    nutrient_demand: str
    row_spacing_m: float | None
    distance_within_row_m: float | None
    expected_yield: Decimal | None
    harvest_method: str
    sowing_depth_m: float | None = None
    seed_rate_direct_value: float | None = None
    seed_rate_direct_unit: str | None = None
    seed_rate_pre_value: float | None = None
    seed_rate_pre_unit: str | None = None
    safety_direct: float | None = None
    safety_pre: float | None = None
    safety_general: float | None = None
    tkg: Decimal | None = None
    seeding_requirement: float | None = None
    seeding_requirement_type: str = ''
    supplier_key: str = 'bingenheimer'
    packaging_sizes: list[dict[str, float | str]] | None = None
    germination_rate: float | None = None
    is_species: bool = False
    # The culture's own rotation break; None falls back to the family default.
    rotation_break_years: int | None = None
    standing_time_years: int | None = None


@dataclass(frozen=True)
class PlanSpec:
    crop_key: str
    bed_key: str
    cultivation_type: str
    planting_date: date
    area_usage_sqm: Decimal
    quantity: int | None = None
    notes: str = ''
    rotation_conflict_accepted: bool = False
    actual_dates: dict[str, date] | None = None
    # Optional explicit rows (#961): row count and the length of each row in metres.
    rows: tuple[int, Decimal] | None = None
    # Optional graphical placement in the bed (#1582): kind and rectangle in metres.
    layout: dict[str, Any] | None = None


def demo_current_year() -> int:
    """The demo's current season year; earlier seasons are derived from it."""
    return timezone.localdate().year


def _has_happened(day: date) -> bool:
    """Whether a demo may record something for `day`; nothing lies ahead (#3250)."""
    return day <= timezone.localdate()


def _reached_actual_dates(dates: dict[str, date]) -> dict[str, date]:
    return {field: day for field, day in dates.items() if _has_happened(day)}


def reset_project_demo_data(project: Project) -> None:
    """Remove farm-planning records from one project before recreating the demo."""
    Task.objects.filter(project=project).delete()
    CropTaskTemplate.objects.filter(project=project).delete()
    HarvestRecord.objects.filter(project=project).delete()
    PlantingPlan.objects.filter(project=project).delete()
    Season.all_objects.filter(project=project).delete()
    BedLayout.objects.filter(project=project).delete()
    FieldLayout.objects.filter(project=project).delete()
    ParcelRotationGroup.objects.filter(project=project).delete()
    Bed.objects.filter(project=project).delete()
    Field.objects.filter(project=project).delete()
    Location.objects.filter(project=project).delete()
    CropSupplierData.objects.filter(project=project).delete()
    SeedPackage.objects.filter(project=project).delete()
    Crop.all_objects.filter(project=project).delete()
    Supplier.objects.filter(project=project).delete()
    # These hard deletes record no ACTION_DELETED revisions, so any surviving
    # history would still describe the wiped rows as "active" and make a later
    # point-in-time restore recreate them (and collide on unique constraints).
    # A demo reset is a clean slate — drop the project's history too.
    EntityRevision.objects.filter(project=project).delete()
    BatchOperation.objects.filter(project=project).delete()


def demo_project_used_filter(prefix: str = '') -> Q:
    """Match demo projects with at least one change made after seeding.

    Seeding records revisions of its own (`Crop.save()` writes one per crop),
    so only revisions after `demo_seeded_at` count. A project without that
    marker counts any revision. Pass `prefix` (e.g. `'project__'`) to filter a
    related model; combine with `.distinct()` when counting.
    """
    from farm.history.geometry_evidence import GEOMETRY_ENTITY_TYPE

    # Geometry evidence is derived from area writes (#1981), never a use of its own.
    # Two ranges keep the condition on the same revision row as the date.
    revision = f'{prefix}entity_revisions__entity_type'
    counted = Q(**{f'{revision}__lt': GEOMETRY_ENTITY_TYPE}) | Q(
        **{f'{revision}__gt': GEOMETRY_ENTITY_TYPE},
    )
    return (
        Q(**{f'{prefix}entity_revisions__created_at__gt': F(f'{prefix}demo_seeded_at')})
        | Q(**{f'{prefix}demo_seeded_at__isnull': True})
    ) & counted


def is_demo_project_description(description: str | None) -> bool:
    """Return whether a project description marks one of the demo templates."""
    return (description or '') in DEMO_PROJECT_DESCRIPTIONS


def find_demo_crop_species(name: str | None) -> CropSpecies | None:
    """Resolve a demo crop name through all language variants in the template."""
    for crop_key in OWN_NAME_SPECIES_CROP_KEYS:
        names = [text['crops'][crop_key][0] for text in DEMO_TEXT.values()]
        if name in names:
            return next(filter(None, map(find_species_by_own_name, names)), None)

    species = find_species_by_common_name(name)
    if species is not None:
        return species

    for text in DEMO_TEXT.values():
        for crop_key, crop_text in text.get('crops', {}).items():
            if crop_text[0] != name:
                continue
            for fallback_text in DEMO_TEXT.values():
                fallback_crop = fallback_text.get('crops', {}).get(crop_key)
                if fallback_crop is None:
                    continue
                species = find_species_by_common_name(fallback_crop[0])
                if species is not None:
                    return species
    return None


GRAPHIC_DEMO_BEDS = {
    'de': ('Wachstumsbeet', 'Erntebeet', 'Misch- und Folgebeet', 'Freies Beispielbeet'),
    'en': ('Growing bed', 'Harvest bed', 'Mixed and succession bed', 'Free example bed'),
    'fr': (
        'Planche en croissance', 'Planche en récolte',
        'Planche mixte et successive', 'Planche libre',
    ),
    'es': (
        'Bancal en crecimiento', 'Bancal en cosecha', 'Bancal mixto y de sucesión', 'Bancal libre',
    ),
    'it': (
        'Aiuola in crescita', 'Aiuola in raccolta',
        'Aiuola mista e in successione', 'Aiuola libera',
    ),
    'pt': (
        'Canteiro em crescimento', 'Canteiro em colheita', 'Canteiro misto e de sucessão',
        'Canteiro livre',
    ),
    'nl': ('Groeibed', 'Oogstbed', 'Meng- en opvolgbed', 'Vrij voorbeeldbed'),
}
GRAPHIC_DEMO_BED_KEYS = ('graphic-growth', 'graphic-harvest', 'graphic-mixed', 'graphic-free')
GRAPHIC_DEMO_TASKS = {
    'de': ('Erntereife prüfen', 'Erntewerkzeug vorbereiten'),
    'en': ('Check harvest readiness', 'Prepare harvest tools'),
    'fr': ('Vérifier la maturité', 'Préparer les outils de récolte'),
    'es': ('Comprobar la madurez', 'Preparar las herramientas de cosecha'),
    'it': ('Controllare la maturazione', 'Preparare gli attrezzi per la raccolta'),
    'pt': ('Verificar o ponto de colheita', 'Preparar as ferramentas de colheita'),
    'nl': ('Oogstrijpheid controleren', 'Oogstgereedschap voorbereiden'),
}



def _has_complete_translation(reference: Any, translated: Any) -> bool:
    if isinstance(reference, dict):
        return isinstance(translated, dict) and all(
            key in translated and _has_complete_translation(value, translated[key])
            for key, value in reference.items()
        )
    if isinstance(reference, list | tuple):
        return (
            isinstance(translated, type(reference))
            and len(reference) == len(translated)
            and all(_has_complete_translation(value, translated[index])
                    for index, value in enumerate(reference))
        )
    if isinstance(reference, str):
        return isinstance(translated, str) and (not reference or bool(translated.strip()))
    return translated == reference


def resolve_demo_language(language_code: str | None) -> str:
    """Resolve a requested demo language to one that has demo templates.

    Unknown or missing codes keep German as the template default; a supported
    UI language without complete content falls back to English as a whole.
    """
    language = normalize_language_tag(language_code) or DEMO_LANGUAGE_DEFAULT
    bundles = (
        DEMO_TEXT, FEATURE_TEXT, DEMO_PROJECT_NAMES,
        DEMO_PERSONAL_PROJECT_DESCRIPTIONS, DEMO_SCREENSHOT_PROJECT_DESCRIPTIONS,
        BULK_BED_EXAMPLE_NOTES, DEMO_ROTATION_GROUP_NAMES, DEMO_ORCHARD_CROP_NAMES,
        GRAPHIC_DEMO_BEDS, GRAPHIC_DEMO_TASKS, GEOMETRY_DEMO_BEDS, GEOMETRY_DEMO_NOTES,
    )
    complete = all(
        _has_complete_translation(bundle[DEMO_LANGUAGE_FALLBACK], bundle.get(language))
        for bundle in bundles
    )
    return language if complete else DEMO_LANGUAGE_FALLBACK


def resolve_demo_request_language(request: Any) -> str:
    """Resolve the demo template language from a request, defaulting to German."""
    return resolve_demo_language(resolve_request_language(request, default=DEMO_LANGUAGE_DEFAULT))


def get_demo_project_name(language_code: str | None) -> str:
    """Return the localized demo project name."""
    language = resolve_demo_language(language_code)
    return DEMO_PROJECT_NAMES[language]


def get_demo_project_description(language_code: str | None, *, screenshot: bool = False) -> str:
    """Return the localized demo project description."""
    language = resolve_demo_language(language_code)
    descriptions = DEMO_SCREENSHOT_PROJECT_DESCRIPTIONS if screenshot else DEMO_PERSONAL_PROJECT_DESCRIPTIONS
    return descriptions[language]


def _season_lookup(project: Project, owner: Any | None) -> Callable[[date], Season]:
    """``get_or_create_season_for_date`` that reads each season only once.

    Seeding asks for the same few seasons for dozens of plans, and nothing
    changes a season while the demo is being populated.
    """
    seasons: list[Season] = []

    def season_for(day: date) -> Season:
        for season in seasons:
            if season.start_date <= day <= season.end_date:
                return season
        season = get_or_create_season_for_date(project, day, created_by=owner)
        seasons.append(season)
        return season

    return season_for


def _create_graphic_demo_plans(
    project: Project, crops: dict[str, Crop], beds: dict[str, Bed], owner: Any | None, today: date,
) -> None:
    # Each date is relative to the same local reference used for demo tasks.
    # Shared beds use partial area allocations and have no saved crop positions.
    examples = (
        ('graphic-growth', 'karotte', -14, 20, 40),
        ('graphic-harvest', 'mangold', -45, -5, 13),
        ('graphic-mixed', 'salat-maikoenig', -38, -14, -3),
        ('graphic-mixed', 'rote-bete', -12, 25, 40),
        ('graphic-mixed', 'mangold', -18, -2, 20),
    )
    season_for = _season_lookup(project, owner)
    for bed_key, crop_key, plant_offset, harvest_offset, end_offset in examples:
        planted = today + timedelta(days=plant_offset)
        PlantingPlan.objects.create(
            project=project, crop=crops[crop_key], bed=beds[bed_key],
            season=season_for(planted),
            cultivation_type='direct_sowing',
            planting_date=planted,
            harvest_date=today + timedelta(days=harvest_offset),
            harvest_end_date=today + timedelta(days=end_offset),
            harvest_date_is_explicit=True, harvest_end_date_is_explicit=True,
            area_usage_sqm=Decimal('4.0'),
            created_by=owner, updated_by=owner,
        )


def _create_graphic_demo_tasks(
    project: Project, bed: Bed, owner: Any | None, today: date, language: str,
) -> None:
    plan = PlantingPlan.objects.get(project=project, bed=bed)
    season = get_or_create_season_for_date(project, today, created_by=owner)
    for title, status, offset in zip(
        GRAPHIC_DEMO_TASKS[language], ('pending', 'completed'), (2, -1), strict=True,
    ):
        Task.objects.create(
            project=project, season=season, planting_plan=plan, field=bed.field, crop=plan.crop,
            title=title, status=status, due_date=today + timedelta(days=offset),
        )


def _create_demo_orchard(
    project: Project, parcel: Field, owner: Any, language: str, year: int,
) -> None:
    species = find_demo_crop_species('Apple') or find_demo_crop_species('Apfel')
    if species is not None:
        # The general Kultur is planned like its varieties, so a new variety
        # inherits a perennial planting instead of the single-cycle fallback (#2395).
        Crop.objects.create(
            project=project, name=DEMO_ORCHARD_CROP_NAMES[language], crop_species=species,
            life_cycle='perennial', planning_type='perennial', standing_time_years=18,
            cultivation_types=['pre_cultivation'],
        )
    crop = Crop.objects.create(
        project=project, name=DEMO_ORCHARD_CROP_NAMES[language], variety='Topaz',
        crop_species=species,
        life_cycle='perennial', planning_type='perennial', standing_time_years=18,
        cultivation_types=['pre_cultivation'],
        row_spacing_m=4.5, distance_within_row_m=4,
        estimated_canopy_diameter_m=Decimal('3.80'),
        annual_harvest_window='09-10/10-10', first_harvest_delay_years=2,
    )
    planted = date(year, 4, 18)
    season = get_or_create_season_for_date(project, planted, created_by=owner)
    PlantingPlan.objects.create(
        project=project, season=season, crop=crop, parcel=parcel, planting_date=planted,
        clearing_date=date(year + 18, 4, 18),
        cultivation_type=PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT,
        estimated_canopy_diameter_m=crop.estimated_canopy_diameter_m,
        individual_positions=[
            {
                'id': str(uuid5(NAMESPACE_URL, f'openfarmplanner:demo:{project.pk}:apple:{index}')),
                'x_m': x_m, 'y_m': y_m,
            }
            for index, (x_m, y_m) in enumerate(((1.5, 4), (2, 8.5), (2, 13)), start=1)
        ],
        created_by=owner, updated_by=owner,
    )
    # Leave one example directly in Hofgarten, east of both measured parcels.
    PlantingPlan.objects.create(
        project=project, season=season, crop=crop, site=parcel.location, planting_date=planted,
        clearing_date=date(year + 18, 4, 18),
        cultivation_type=PlantingPlan.CULTIVATION_TYPE_PURCHASED_TRANSPLANT,
        estimated_canopy_diameter_m=crop.estimated_canopy_diameter_m,
        individual_positions=[{
            'id': str(uuid5(NAMESPACE_URL, f'openfarmplanner:demo:{project.pk}:site-apple')),
            'x_m': 21, 'y_m': 8,
        }],
        created_by=owner, updated_by=owner,
    )


def populate_demo_project(
    project: Project,
    *,
    owner: Any | None = None,
    language_code: str | None = None,
    current_year: int | None = None,
) -> None:
    """Create a compact, realistic demo farm for screenshots and local demos.

    ``current_year`` defaults to today's year; time-pinned E2E suites pass a
    fixed year so their screenshots do not change at the turn of the year.
    """
    language = resolve_demo_language(language_code)
    year = current_year if current_year is not None else demo_current_year()
    today = timezone.localdate()
    reference_date = date(year, 5, 15) if current_year is not None or today.year != year else today
    with transaction.atomic():
        reset_project_demo_data(project)

        suppliers = _create_suppliers(project)
        # The areas exist from the earliest season with demo plans, so plans of
        # every demo season find their recorded measurements.
        first_demo_season = get_or_create_season_for_date(
            project, date(year - DEMO_PAST_SEASONS, 5, 15), created_by=owner,
        )
        with geometry_creation_season(first_demo_season), batched_initial_versions():
            locations, fields, beds = _create_area_hierarchy(project, language_code=language)
        _create_layouts(project, fields, beds)
        _create_parcel_rotation(project, fields, beds, language)
        with seeding_before_plans(project.pk):
            crops = _create_crops(project, suppliers, language_code=language)
            populate_demo_crop_features(project, crops, suppliers, language_code=language)
            _copy_general_values_to_unlinked_varieties(crops.values())
        _create_planting_plans(
            project,
            crops,
            beds,
            owner,
            language_code=language,
            current_year=year,
        )
        _create_graphic_demo_plans(project, crops, beds, owner, reference_date)
        assign_unassigned_planting_plans(project, owner=owner)
        _create_demo_orchard(project, fields['fruehbeete'], owner, language, year)
        get_or_create_season_for_date(project, date(year + 1, 1, 1), created_by=owner)
        _create_demo_geometry_history(project, fields['schlag-nord'], crops, owner, language, year)
        _create_demo_harvests(project, crops, beds, language, year)
        _create_demo_crop_losses(project, crops, beds, language, year)
        _create_demo_previous_season_reference(project, crops, beds, year)
        populate_demo_tasks(
            project, owner=owner, fields=fields, beds=beds, language_code=language,
            today=reference_date,
        )
        _create_graphic_demo_tasks(
            project, beds['graphic-harvest'], owner, reference_date, language,
        )
        project.demo_seeded_at = timezone.now()
        project.default_bed_length_m = 10
        project.default_bed_width_m = 1.2
        Project.objects.filter(pk=project.pk).update(
            demo_seeded_at=project.demo_seeded_at,
            default_bed_length_m=project.default_bed_length_m,
            default_bed_width_m=project.default_bed_width_m,
        )


def populate_public_demo_library_from_project(project: Project, *, owner: Any | None = None, language_code: str | None = None) -> None:
    """Create public-library demo rows from the local demo project without supplier data."""
    language = resolve_demo_language(language_code)
    with transaction.atomic():
        PublicCrop.objects.filter(source_project=project).delete()
        for crop in Crop.objects.filter(project=project).order_by('name', 'variety'):
            seed_rate_by_cultivation: dict[str, dict[str, float | str]] = {}
            if crop.seed_rate_direct_value is not None and crop.seed_rate_direct_unit:
                seed_rate_by_cultivation['direct_sowing'] = {
                    'value': crop.seed_rate_direct_value,
                    'unit': crop.seed_rate_direct_unit,
                }
            if crop.seed_rate_pre_cultivation_value is not None and crop.seed_rate_pre_cultivation_unit:
                seed_rate_by_cultivation['pre_cultivation'] = {
                    'value': crop.seed_rate_pre_cultivation_value,
                    'unit': crop.seed_rate_pre_cultivation_unit,
                }

            PublicCrop.objects.create(
                status=PublicCrop.STATUS_PUBLISHED,
                created_by=owner if owner and getattr(owner, 'pk', None) else None,
                name=(
                    crop.crop_species.canonical_name(language)
                    if crop.crop_species is not None
                    else crop.name
                ),
                variety=crop.variety or '',
                notes=crop.notes or '',
                crop_species=crop.crop_species,
                original_language_code=language,
                source_project_crop=crop,
                source_project=project,
                crop_family_id=crop.crop_family_id,
                nutrient_demand=crop.nutrient_demand,
                life_cycle=crop.life_cycle,
                recommended_planning_type=crop.planning_type,
                standing_time_years=crop.standing_time_years,
                cultivation_types=crop.cultivation_types or [],
                cultivation_type=crop.cultivation_type,
                growth_duration_pre_cultivation_days=crop.growth_duration_pre_cultivation_days,
                growth_duration_direct_sowing_days=crop.growth_duration_direct_sowing_days,
                harvest_duration_days=crop.harvest_duration_days,
                propagation_duration_days=crop.propagation_duration_days,
                harvest_method=crop.harvest_method,
                expected_yield=crop.expected_yield,
                average_harvest_piece_weight_g=crop.average_harvest_piece_weight_g,
                average_harvest_bunch_weight_g=crop.average_harvest_bunch_weight_g,
                distance_within_row_m=crop.distance_within_row_m,
                row_spacing_m=crop.row_spacing_m,
                sowing_depth_m=crop.sowing_depth_m,
                seed_rate_by_cultivation=seed_rate_by_cultivation or None,
                thousand_kernel_weight_g=crop.thousand_kernel_weight_g,
                seeding_requirement=crop.seeding_requirement,
                seeding_requirement_type=crop.seeding_requirement_type,
                display_color=crop.display_color,
                seed_packages=[],
                botanical_name=crop.botanical_name,
                companions=library_companions(crop)[0] if not crop.variety else [],
                **{field: getattr(crop, field) for field in GERMINATION_FIELDS},
            )


def create_or_reset_demo_project(
    *,
    user_email: str = DEMO_USER_EMAIL,
    username: str = DEMO_USERNAME,
    password: str = DEMO_PASSWORD,
    project_name: str | None = None,
    project_slug: str = DEMO_PROJECT_SLUG,
    language_code: str | None = None,
    seed_public_library: bool = False,
) -> DemoProjectResult:
    """Create a local demo user/project and replace the project's demo data."""
    language = resolve_demo_language(language_code)
    resolved_project_name = project_name or get_demo_project_name(language)
    project_description = get_demo_project_description(language, screenshot=True)
    with transaction.atomic():
        user, created_user = get_or_create_project_user(
            email=user_email,
            username=username,
            password=password,
        )

        project, created_project = Project.objects.get_or_create(
            slug=project_slug,
            defaults={
                'name': resolved_project_name,
                'description': project_description,
            },
        )
        if not created_project:
            project.name = resolved_project_name
            project.description = project_description
            project.deleted_at = None
            project.is_active = True
            project.save(update_fields=['name', 'description', 'deleted_at', 'is_active', 'updated_at'])

        ProjectMembership.objects.update_or_create(
            user=user,
            project=project,
            defaults={'role': ProjectMembership.ROLE_ADMIN},
        )
        settings_obj, _ = UserProjectSettings.objects.get_or_create(user=user)
        settings_obj.default_project = project
        settings_obj.last_project = project
        settings_obj.save(update_fields=['default_project', 'last_project', 'updated_at'])

        populate_demo_project(project, owner=user, language_code=language)
        if seed_public_library:
            populate_public_demo_library_from_project(project, owner=user, language_code=language)

    return DemoProjectResult(
        project=project,
        user=user,
        created_project=created_project,
        created_user=created_user,
    )


def create_personal_demo_project(
    *,
    user: Any,
    project_name: str | None = None,
    language_code: str | None = None,
) -> DemoProjectResult:
    """Create or return one editable demo project owned by the given user."""
    language = resolve_demo_language(language_code)
    resolved_project_name = project_name or get_demo_project_name(language)
    project_description = get_demo_project_description(language)
    with transaction.atomic():
        locked_user = User.objects.select_for_update().get(pk=user.pk)
        existing_project = (
            Project.objects.select_for_update()
            .filter(
                memberships__user=locked_user,
                name=resolved_project_name,
                description=project_description,
                is_active=True,
                deleted_at__isnull=True,
            )
            .order_by('id')
            .first()
        )
        if existing_project is not None:
            _apply_project_settings(user=locked_user, project=existing_project)
            return DemoProjectResult(
                project=existing_project,
                user=locked_user,
                created_project=False,
                created_user=False,
            )

        ensure_project_capacity(locked_user)
        project = Project.objects.create(
            name=resolved_project_name,
            slug=_build_unique_demo_project_slug(resolved_project_name),
            description=project_description,
        )
        ProjectMembership.objects.create(
            user=locked_user,
            project=project,
            role=ProjectMembership.ROLE_ADMIN,
        )
        _apply_project_settings(user=locked_user, project=project)
        populate_demo_project(project, owner=locked_user, language_code=language)

    return DemoProjectResult(
        project=project,
        user=locked_user,
        created_project=True,
        created_user=False,
    )


def _apply_project_settings(*, user: Any, project: Project) -> None:
    settings_obj, _ = UserProjectSettings.objects.get_or_create(user=user)
    update_fields = ['last_project', 'updated_at']
    if settings_obj.default_project_id is None:
        settings_obj.default_project = project
        update_fields.append('default_project')
    settings_obj.last_project = project
    settings_obj.save(update_fields=update_fields)


def _build_unique_demo_project_slug(project_name: str) -> str:
    base_slug = slugify(project_name) or get_random_string(8).lower()
    candidate = base_slug
    suffix = 2
    while Project.objects.filter(slug=candidate).exists():
        candidate = f'{base_slug}-{suffix}'
        suffix += 1
    return candidate


def _create_suppliers(project: Project) -> dict[str, Supplier]:
    specs = {
        'bingenheimer': ('Bingenheimer Saatgut', 'https://www.bingenheimersaatgut.de'),
        'sativa': ('Sativa Rheinau', 'https://www.sativa.bio'),
        'reinsaat': ('Reinsaat', 'https://www.reinsaat.at'),
    }
    return {
        key: Supplier.objects.create(name=name, homepage_url=url, project=project)
        for key, (name, url) in specs.items()
    }


def _create_area_hierarchy(
    project: Project,
    *,
    language_code: str,
) -> tuple[dict[str, Location], dict[str, Field], dict[str, Bed]]:
    text = DEMO_TEXT[language_code]
    locations = {
        'hofgarten': Location.objects.create(
            name=text['locations']['hofgarten'][0],
            description=text['locations']['hofgarten'][1],
            soil_type='loam',
            exposure='south',
            light_condition='sunny',
            soil_moisture='normal',
            irrigation='available',
            length_m=42.0,
            width_m=24.0,
            project=project,
        ),
        'bachacker': Location.objects.create(
            name=text['locations']['bachacker'][0],
            description=text['locations']['bachacker'][1],
            soil_type='loam',
            exposure='flat',
            light_condition='sunny',
            soil_moisture='moist',
            irrigation='unavailable',
            length_m=50.0,
            width_m=20.0,
            bed_path_spacing_m=0.45,
            parcel_path_spacing_m=1.0,
            project=project,
        ),
        'lindenhof': Location.objects.create(
            name=text['locations']['lindenhof'][0],
            description=text['locations']['lindenhof'][1],
            soil_type='loam',
            exposure='flat',
            length_m=55.0,
            width_m=24.0,
            project=project,
        ),
    }

    field_specs = [
        ('fruehbeete', text['fields']['fruehbeete'], 'hofgarten', 36.0, 7.5),
        ('tunnel', text['fields']['tunnel'], 'hofgarten', 30.0, 8.0),
        ('wurzel', text['fields']['wurzel'], 'bachacker', 45.0, 6.0),
        ('kohl', text['fields']['kohl'], 'bachacker', 42.0, 6.0),
        ('schlag-nord', text['fields']['schlag-nord'], 'lindenhof', 48.0, 8.0),
        ('schlag-sued', text['fields']['schlag-sued'], 'lindenhof', 48.0, 8.0),
    ]
    # Site conditions (#1075): every field inherits its location's defaults;
    # the tunnel records its environment and overrides irrigation, and the
    # cabbage field overrides the soil type.
    field_conditions: dict[str, dict[str, str]] = {
        'fruehbeete': {'cultivation_environment': 'open_field'},
        'tunnel': {'cultivation_environment': 'polytunnel', 'soil_moisture': 'dry'},
        'kohl': {'soil_type': 'clay'},
    }
    fields = {
        key: Field.objects.create(
            name=name,
            location=locations[location_key],
            length_m=length_m,
            width_m=width_m,
            project=project,
            notes=BULK_BED_EXAMPLE_NOTES[language_code] if key == 'wurzel' else '',
            **field_conditions.get(key, {}),
        )
        for key, name, location_key, length_m, width_m in field_specs
    }

    bed_notes = text['bed_notes']
    bed_specs = [
        ('salat-1', text['beds']['salat-1'], 'fruehbeete', 12.0, 0.75),
        ('salat-2', text['beds']['salat-2'], 'fruehbeete', 12.0, 0.75),
        ('kraeuter', text['beds']['kraeuter'], 'fruehbeete', 12.0, 0.75),
        ('tomate-1', text['beds']['tomate-1'], 'tunnel', 24.0, 0.80),
        ('tomate-2', text['beds']['tomate-2'], 'tunnel', 24.0, 0.80),
        ('gurke', text['beds']['gurke'], 'tunnel', 24.0, 0.80),
        ('karotte-1', text['beds']['karotte-1'], 'wurzel', 25.0, 0.75),
        ('karotte-2', text['beds']['karotte-2'], 'wurzel', 25.0, 0.75),
        ('rote-bete', text['beds']['rote-bete'], 'wurzel', 25.0, 0.75),
        ('kohlrabi', text['beds']['kohlrabi'], 'kohl', 22.0, 0.75),
        ('zucchini', text['beds']['zucchini'], 'kohl', 18.0, 1.20),
        ('reserve', text['beds']['reserve'], 'kohl', 18.0, 1.20),
        ('kartoffel-1', text['beds']['kartoffel-1'], 'schlag-nord', 20.0, 1.20),
        ('kartoffel-2', text['beds']['kartoffel-2'], 'schlag-nord', 20.0, 1.20),
        ('brokkoli', text['beds']['brokkoli'], 'schlag-nord', 20.0, 1.20),
        ('kohlbeet', text['beds']['kohlbeet'], 'schlag-nord', 20.0, 1.20),
        ('bohnen', text['beds']['bohnen'], 'schlag-sued', 20.0, 1.20),
        ('lauch', text['beds']['lauch'], 'schlag-sued', 20.0, 1.20),
        ('mais', text['beds']['mais'], 'schlag-sued', 20.0, 1.20),
        ('kuerbis', text['beds']['kuerbis'], 'schlag-sued', 20.0, 1.20),
        *[(key, name, 'schlag-sued', 12.0, 1.20) for key, name in zip(
            GRAPHIC_DEMO_BED_KEYS, GRAPHIC_DEMO_BEDS[language_code], strict=True,
        )],
    ]
    # One explicit bed override: the herb bed lies in the hedge's shadow.
    bed_conditions: dict[str, dict[str, str]] = {'kraeuter': {'light_condition': 'partial_shade'}}
    beds = {
        key: Bed.objects.create(
            name=name,
            field=fields[field_key],
            length_m=length_m,
            width_m=width_m,
            notes=bed_notes.get(key, ''),
            project=project,
            **bed_conditions.get(key, {}),
        )
        for key, name, field_key, length_m, width_m in bed_specs
    }

    return locations, fields, beds


DEMO_BOUNDARY_ORIGIN = 22.0


def _create_parcel_rotation(
    project: Project, fields: dict[str, Field], beds: dict[str, Bed], language: str,
) -> None:
    group = ParcelRotationGroup.objects.create(
        project=project, name=DEMO_ROTATION_GROUP_NAMES[language],
    )
    order = (
        ('fruehbeete', ('salat-1', 'salat-2', 'kraeuter')),
        ('tunnel', ('tomate-1', 'tomate-2', 'gurke')),
    )
    for position, (parcel, bed_keys) in enumerate(order, start=1):
        group.members.create(
            project=project, field=fields[parcel], position=position,
            bed_order=[beds[key].pk for key in bed_keys],
        )


def _create_layouts(
    project: Project,
    fields: dict[str, Field],
    beds: dict[str, Bed],
) -> None:
    # Two pairs demonstrate the default 75 cm and custom 100 cm gaps at 18 units/m.
    field_positions = {
        'fruehbeete': (40, 40),
        'tunnel': (188.5, 40),
        'wurzel': (40, 40),
        'kohl': (166, 40),
        'schlag-nord': (40, 40),
        'schlag-sued': (240, 40),
    }
    FieldLayout.objects.bulk_create([
        FieldLayout(
            field=field, location=field.location, project=project,
            x=field_positions[key][0], y=field_positions[key][1],
        )
        for key, field in fields.items()
    ])
    # Each location's boundary starts 1 m (18 canvas units) above and left of
    # its plots, so the plots sit inside the site with free space all around.
    Location.objects.filter(project=project).update(
        boundary_x=DEMO_BOUNDARY_ORIGIN, boundary_y=DEMO_BOUNDARY_ORIGIN,
    )

    # Hofgarten's three early beds have two valid paths. A sideways move of
    # the middle bed is enough to show a narrow path or an overlap warning.
    # The first pair at Acker am Bach uses the custom gap.
    # Bed positions use the parcel's usable width, excluding the 10-unit borders.
    bed_positions = {
        'salat-1': (12, 12),
        'salat-2': (28.1, 12),
        'kraeuter': (44.2, 12),
        'tomate-1': (14, 18),
        'tomate-2': (54, 18),
        'gurke': (94, 18),
        'karotte-1': (8, 20),
        'karotte-2': (25.6, 20),
        'rote-bete': (68, 20),
        'kohlrabi': (8, 24),
        'zucchini': (36, 24),
        'reserve': (64, 24),
        'kartoffel-1': (8, 24),
        'kartoffel-2': (36, 24),
        'brokkoli': (64, 24),
        'kohlbeet': (92, 24),
        'bohnen': (8, 24),
        'lauch': (36, 24),
        'mais': (64, 24),
        'kuerbis': (92, 24),
        **{key: (8 + index * 28, 432) for index, key in enumerate(GRAPHIC_DEMO_BED_KEYS)},
    }
    BedLayout.objects.bulk_create([
        BedLayout(
            bed=bed,
            location=bed.field.location,
            project=project,
            x=bed_positions[key][0],
            y=bed_positions[key][1],
        )
        for key, bed in beds.items()
    ])


def _demo_geometry_version(bed: Bed, season: Season, origin: str, width_m: float, **extra: Any):
    return GrowingAreaGeometryVersion(
        project=bed.project, bed=bed, parent_field=bed.field, effective_from=season.start_date,
        original_season=season, origin=origin, length_m=10.0, width_m=width_m,
        confirmed_area_sqm=Decimal(str(10 * width_m)).quantize(Decimal('0.1')),
        measurement_basis=GrowingAreaGeometryVersion.BASIS_DIMENSIONS, **extra,
    )


def _create_demo_geometry_history(
    project: Project, parcel: Field, crops: dict[str, Crop], owner: Any, language: str, year: int,
) -> None:
    """A widened bed (10 → 15 m²) and a bed retired from the next season (#1634)."""
    previous = get_or_create_season_for_date(project, date(year - 1, 6, 1), created_by=owner)
    current = get_or_create_season_for_date(project, date(year, 6, 1), created_by=owner)
    following = get_or_create_season_for_date(
        project, current.end_date + timedelta(days=1), created_by=owner,
    )
    beds = []
    for name, note, width_m in zip(
        GEOMETRY_DEMO_BEDS[language], GEOMETRY_DEMO_NOTES[language], (1.5, 1.2), strict=True,
    ):
        bed = Bed(project=project, field=parcel, name=name, notes=note, length_m=10.0,
                  width_m=width_m)
        # The dated history below replaces the setup record a save would write.
        bed._skip_geometry_sync = True
        bed.save()
        beds.append(bed)
    widened, retired = beds
    new_area = GrowingAreaGeometryVersion.ORIGIN_NEW_AREA
    GrowingAreaGeometryVersion.objects.bulk_create([
        _demo_geometry_version(widened, previous, new_area, 1.0),
        _demo_geometry_version(
            widened, current, GrowingAreaGeometryVersion.ORIGIN_PHYSICAL_CHANGE, 1.5,
        ),
        _demo_geometry_version(retired, previous, new_area, 1.2),
        _demo_geometry_version(
            retired, following, GrowingAreaGeometryVersion.ORIGIN_RETIREMENT, 1.2,
            state=GrowingAreaGeometryVersion.STATE_RETIRED,
        ),
    ])
    for bed, x in ((widened, 8), (retired, 44)):
        BedLayout.objects.create(bed=bed, location=parcel.location, project=project, x=x, y=432)
    # Previous-season peas only: no rotation finding, and the current season's
    # yield, seed and young-plant stories stay unchanged.
    for bed, area in ((widened, '8'), (retired, '10')):
        PlantingPlan.objects.create(
            project=project, season=previous, crop=crops['erbse'], bed=bed,
            planting_date=date(year - 1, 4, 5), cultivation_type='direct_sowing',
            area_usage_sqm=Decimal(area), created_by=owner, updated_by=owner,
        )


def _copy_general_values_to_unlinked_varieties(crops: Iterable[Crop]) -> None:
    """Give each variety without a species link what it would otherwise inherit.

    Only unlinked varieties: a linked one keeps inheriting from its general crop.
    Runs after all crop data is seeded, so it covers every inheritable field.
    """
    unlinked = [crop for crop in crops if crop.crop_species_id is None]
    generals = {crop.name: crop for crop in unlinked if not crop.variety}
    windows = load_timing_window_index([crop.pk for crop in unlinked])
    for variety in unlinked:
        general = generals.get(variety.name)
        if not variety.variety or general is None:
            continue
        for field in CROP_STORED_INHERITABLE_FIELDS:
            if get_crop_field_value(variety, field) in (None, '', []):
                set_crop_field_value(variety, field, get_crop_field_value(general, field))
        if not windows.get(variety.pk):
            variety.pending_timing_windows = list(windows.get(general.pk, ()))
        variety.save()


def _create_crops(project: Project, suppliers: dict[str, Supplier], *, language_code: str) -> dict[str, Crop]:
    crop_text = DEMO_TEXT[language_code]['crops']
    crop_specs = [
        CropSpec(
            key='tomate-art',
            name=crop_text['tomate'][0],
            variety='',
            color='#b91c1c',
            cultivation_types=['pre_cultivation'],
            growth_days=78,
            harvest_days=56,
            propagation_days=45,
            crop_family=crop_text['tomate'][2],
            nutrient_demand='high',
            row_spacing_m=0.80,
            distance_within_row_m=0.50,
            expected_yield=Decimal('4.50'),
            harvest_method='per_plant',
            sowing_depth_m=0.005,
            seed_rate_pre_value=1.0,
            seed_rate_pre_unit='seeds_per_plant',
            safety_pre=20,
            tkg=Decimal('3.10'),
            is_species=True,
        ),
        CropSpec(
            key='tomate',
            name=crop_text['tomate'][0],
            variety='Roma',
            color='#dc2626',
            cultivation_types=[],
            growth_days=72,
            harvest_days=None,
            propagation_days=None,
            crop_family=None,
            nutrient_demand='',
            row_spacing_m=0.70,
            distance_within_row_m=0.45,
            expected_yield=Decimal('4.20'),
            harvest_method='',
            tkg=Decimal('3.20'),
            supplier_key='reinsaat',
            packaging_sizes=[{'size_value': 25, 'size_unit': 'seeds'}, {'size_value': 100, 'size_unit': 'seeds'}],
            germination_rate=85,
        ),
        CropSpec(
            key='tomate-moneymaker',
            name=crop_text['tomate'][0],
            variety='Moneymaker',
            color='#ef4444',
            cultivation_types=[],
            growth_days=None,
            harvest_days=65,
            propagation_days=None,
            crop_family=None,
            nutrient_demand='',
            row_spacing_m=None,
            distance_within_row_m=0.55,
            expected_yield=Decimal('5.20'),
            harvest_method='',
            tkg=None,
            supplier_key='bingenheimer',
            packaging_sizes=[{'size_value': 20, 'size_unit': 'seeds'}, {'size_value': 100, 'size_unit': 'seeds'}],
            germination_rate=86,
        ),
        CropSpec(
            key='tomate-san-marzano',
            name=crop_text['tomate'][0],
            variety='San Marzano',
            color='#991b1b',
            cultivation_types=[],
            growth_days=84,
            harvest_days=50,
            propagation_days=None,
            crop_family=None,
            nutrient_demand='',
            row_spacing_m=0.90,
            distance_within_row_m=0.60,
            expected_yield=Decimal('4.80'),
            harvest_method='',
            tkg=Decimal('3.40'),
            supplier_key='sativa',
            packaging_sizes=[{'size_value': 25, 'size_unit': 'seeds'}, {'size_value': 250, 'size_unit': 'seeds'}],
            germination_rate=84,
        ),
        CropSpec(
            key='karotte-art',
            name=crop_text['karotte'][0],
            variety='',
            color='#ea580c',
            cultivation_types=['direct_sowing'],
            growth_days=100,
            harvest_days=28,
            propagation_days=None,
            crop_family=crop_text['karotte'][2],
            nutrient_demand='medium',
            row_spacing_m=0.25,
            distance_within_row_m=0.04,
            expected_yield=Decimal('3.80'),
            harvest_method='per_sqm',
            sowing_depth_m=0.015,
            seed_rate_direct_value=0.7,
            seed_rate_direct_unit='g_per_m2',
            safety_direct=12,
            tkg=Decimal('1.20'),
            is_species=True,
        ),
        CropSpec(
            key='karotte',
            name=crop_text['karotte'][0],
            variety=crop_text['karotte'][1],
            color='#f97316',
            cultivation_types=[],
            growth_days=95,
            harvest_days=None,
            propagation_days=None,
            crop_family=None,
            nutrient_demand='',
            row_spacing_m=None,
            distance_within_row_m=None,
            expected_yield=None,
            harvest_method='',
            tkg=None,
            supplier_key='bingenheimer',
            packaging_sizes=[{'size_value': 5, 'size_unit': 'g'}, {'size_value': 25, 'size_unit': 'g'}],
            germination_rate=82,
        ),
        CropSpec(
            key='karotte-rodelika',
            name=crop_text['karotte'][0],
            variety='Rodelika',
            color='#fb923c',
            cultivation_types=[],
            growth_days=110,
            harvest_days=35,
            propagation_days=None,
            crop_family=None,
            nutrient_demand='',
            row_spacing_m=0.30,
            distance_within_row_m=0.06,
            expected_yield=Decimal('4.20'),
            harvest_method='',
            seed_rate_direct_value=0.8,
            seed_rate_direct_unit='g_per_m2',
            safety_direct=15,
            tkg=Decimal('1.35'),
            supplier_key='reinsaat',
            packaging_sizes=[{'size_value': 10, 'size_unit': 'g'}, {'size_value': 50, 'size_unit': 'g'}],
            germination_rate=80,
        ),
        CropSpec(
            key='kopfsalat-art',
            name=crop_text['kopfsalat'][0],
            variety='',
            color='#4d7c0f',
            cultivation_types=['pre_cultivation'],
            growth_days=44,
            harvest_days=10,
            propagation_days=24,
            crop_family=crop_text['kopfsalat'][2],
            nutrient_demand='medium',
            row_spacing_m=0.30,
            distance_within_row_m=0.30,
            expected_yield=Decimal('2.20'),
            harvest_method='per_sqm',
            sowing_depth_m=None,
            seed_rate_pre_value=1.0,
            seed_rate_pre_unit='seeds_per_plant',
            safety_pre=20,
            tkg=None,
            is_species=True,
        ),
        CropSpec(
            key='salat-maikoenig',
            name=crop_text['kopfsalat'][0],
            variety=crop_text['kopfsalat'][1],
            color='#84cc16',
            cultivation_types=['direct_sowing'],
            growth_days=50,
            harvest_days=8,
            propagation_days=None,
            crop_family=None,
            nutrient_demand='',
            row_spacing_m=0.25,
            distance_within_row_m=0.25,
            expected_yield=Decimal('1.80'),
            harvest_method='',
            seed_rate_direct_value=0.25,
            seed_rate_direct_unit='g_per_m2',
            safety_direct=15,
            tkg=None,
            supplier_key='bingenheimer',
            packaging_sizes=[{'size_value': 5, 'size_unit': 'g'}],
            germination_rate=84,
        ),
        CropSpec(
            key='pfluecksalat-art',
            name=crop_text['pfluecksalat'][0],
            variety='',
            color='#3f6212',
            cultivation_types=['pre_cultivation'],
            growth_days=35,
            harvest_days=28,
            propagation_days=24,
            crop_family=crop_text['pfluecksalat'][2],
            nutrient_demand='medium',
            row_spacing_m=0.30,
            distance_within_row_m=0.25,
            expected_yield=Decimal('2.00'),
            harvest_method='per_sqm',
            sowing_depth_m=None,
            seed_rate_pre_value=1.0,
            seed_rate_pre_unit='seeds_per_plant',
            safety_pre=20,
            tkg=None,
            is_species=True,
        ),
        CropSpec(
            key='salat',
            name=crop_text['pfluecksalat'][0],
            variety=crop_text['pfluecksalat'][1],
            color='#65a30d',
            cultivation_types=[],
            growth_days=42,
            harvest_days=None,
            propagation_days=None,
            crop_family=None,
            nutrient_demand='',
            row_spacing_m=None,
            distance_within_row_m=None,
            expected_yield=None,
            harvest_method='',
            tkg=Decimal('1.10'),
            supplier_key='sativa',
            packaging_sizes=[{'size_value': 250, 'size_unit': 'seeds'}, {'size_value': 1000, 'size_unit': 'seeds'}],
            germination_rate=88,
        ),
        CropSpec(
            key='gurke-art',
            name=crop_text['gurke'][0],
            variety='',
            color='#15803d',
            cultivation_types=['pre_cultivation', 'direct_sowing'],
            growth_days=58,
            harvest_days=45,
            propagation_days=28,
            crop_family=crop_text['gurke'][2],
            nutrient_demand='high',
            row_spacing_m=0.80,
            distance_within_row_m=0.40,
            expected_yield=Decimal('5.00'),
            harvest_method='per_plant',
            sowing_depth_m=0.02,
            seed_rate_pre_value=1.0,
            seed_rate_pre_unit='seeds_per_plant',
            seed_rate_direct_value=2.0,
            seed_rate_direct_unit='seeds_per_plant',
            safety_pre=20,
            safety_direct=10,
            tkg=Decimal('28.00'),
            is_species=True,
        ),
        CropSpec(
            key='gurke',
            name=crop_text['gurke'][0],
            variety='Arola',
            color='#16a34a',
            cultivation_types=['pre_cultivation'],
            growth_days=55,
            harvest_days=None,
            propagation_days=None,
            crop_family=None,
            nutrient_demand='',
            row_spacing_m=None,
            distance_within_row_m=None,
            expected_yield=Decimal('5.60'),
            harvest_method='',
            tkg=Decimal('26.00'),
            supplier_key='bingenheimer',
            packaging_sizes=[{'size_value': 20, 'size_unit': 'seeds'}, {'size_value': 100, 'size_unit': 'seeds'}],
            germination_rate=86,
        ),
        CropSpec(
            key='mangold-art',
            name=crop_text['mangold'][0],
            variety='',
            color='#5b21b6',
            cultivation_types=['pre_cultivation', 'direct_sowing'],
            growth_days=60,
            harvest_days=75,
            propagation_days=32,
            crop_family=crop_text['mangold'][2],
            nutrient_demand='medium',
            row_spacing_m=0.35,
            distance_within_row_m=0.30,
            expected_yield=Decimal('16.00'),
            harvest_method='per_sqm',
            sowing_depth_m=0.02,
            seed_rate_pre_value=1.0,
            seed_rate_pre_unit='seeds_per_plant',
            seed_rate_direct_value=1.0,
            seed_rate_direct_unit='g_per_m2',
            safety_pre=18,
            safety_direct=12,
            tkg=Decimal('14.00'),
            is_species=True,
        ),
        CropSpec(
            key='mangold',
            name=crop_text['mangold'][0],
            variety=crop_text['mangold'][1],
            color='#7c3aed',
            cultivation_types=['pre_cultivation', 'direct_sowing'],
            growth_days=58,
            harvest_days=70,
            propagation_days=30,
            crop_family=crop_text['mangold'][2],
            nutrient_demand='medium',
            row_spacing_m=0.35,
            distance_within_row_m=0.30,
            expected_yield=Decimal('18.00'),
            harvest_method='per_sqm',
            seed_rate_pre_value=1.0,
            seed_rate_pre_unit='seeds_per_plant',
            seed_rate_direct_value=1.2,
            seed_rate_direct_unit='g_per_m2',
            safety_pre=18,
            safety_direct=10,
            tkg=Decimal('15.00'),
            supplier_key='sativa',
            packaging_sizes=[{'size_value': 5, 'size_unit': 'g'}, {'size_value': 25, 'size_unit': 'g'}],
            germination_rate=80,
        ),
        CropSpec(
            key='rote-bete-art',
            name=crop_text['rote-bete'][0],
            variety='',
            color='#9f1239',
            cultivation_types=['direct_sowing'],
            growth_days=90,
            harvest_days=40,
            propagation_days=None,
            crop_family=crop_text['rote-bete'][2],
            nutrient_demand='medium',
            row_spacing_m=0.30,
            distance_within_row_m=0.08,
            expected_yield=Decimal('28.00'),
            harvest_method='per_sqm',
            sowing_depth_m=0.02,
            seed_rate_direct_value=1.0,
            seed_rate_direct_unit='g_per_m2',
            safety_direct=12,
            tkg=Decimal('12.50'),
            is_species=True,
        ),
        CropSpec(
            key='rote-bete',
            name=crop_text['rote-bete'][0],
            variety=crop_text['rote-bete'][1],
            color='#be123c',
            cultivation_types=['direct_sowing'],
            growth_days=85,
            harvest_days=35,
            propagation_days=None,
            crop_family=crop_text['rote-bete'][2],
            nutrient_demand='medium',
            row_spacing_m=0.30,
            distance_within_row_m=0.08,
            expected_yield=Decimal('30.00'),
            harvest_method='per_sqm',
            seed_rate_direct_value=1.1,
            seed_rate_direct_unit='g_per_m2',
            safety_direct=10,
            tkg=Decimal('13.00'),
            supplier_key='reinsaat',
            packaging_sizes=[{'size_value': 10, 'size_unit': 'g'}, {'size_value': 50, 'size_unit': 'g'}],
            germination_rate=84,
        ),
        CropSpec(
            key='kohlrabi-art',
            name=crop_text['kohlrabi'][0],
            variety='',
            color='#1d4ed8',
            cultivation_types=['pre_cultivation'],
            growth_days=52,
            harvest_days=16,
            propagation_days=30,
            crop_family=crop_text['kohlrabi'][2],
            nutrient_demand='medium',
            row_spacing_m=0.30,
            distance_within_row_m=0.25,
            expected_yield=Decimal('22.00'),
            harvest_method='per_sqm',
            sowing_depth_m=0.01,
            seed_rate_pre_value=1.0,
            seed_rate_pre_unit='seeds_per_plant',
            safety_pre=18,
            tkg=Decimal('4.00'),
            is_species=True,
        ),
        CropSpec(
            key='kohlrabi',
            name=crop_text['kohlrabi'][0],
            variety=crop_text['kohlrabi'][1],
            color='#2563eb',
            cultivation_types=['pre_cultivation'],
            growth_days=48,
            harvest_days=14,
            propagation_days=28,
            crop_family=crop_text['kohlrabi'][2],
            nutrient_demand='medium',
            row_spacing_m=0.30,
            distance_within_row_m=0.25,
            expected_yield=Decimal('24.00'),
            harvest_method='per_sqm',
            seed_rate_pre_value=1.0,
            seed_rate_pre_unit='seeds_per_plant',
            safety_pre=18,
            tkg=Decimal('4.20'),
            supplier_key='bingenheimer',
            packaging_sizes=[{'size_value': 250, 'size_unit': 'seeds'}, {'size_value': 1000, 'size_unit': 'seeds'}],
            germination_rate=90,
        ),
        CropSpec(
            key='zucchini-art',
            name=crop_text['zucchini'][0],
            variety='',
            color='#115e59',
            cultivation_types=['pre_cultivation'],
            growth_days=48,
            harvest_days=75,
            propagation_days=26,
            crop_family=crop_text['zucchini'][2],
            nutrient_demand='high',
            row_spacing_m=1.20,
            distance_within_row_m=0.80,
            expected_yield=Decimal('40.00'),
            harvest_method='per_plant',
            sowing_depth_m=0.02,
            seed_rate_pre_value=1.0,
            seed_rate_pre_unit='seeds_per_plant',
            safety_pre=20,
            tkg=Decimal('115.00'),
            is_species=True,
        ),
        CropSpec(
            key='zucchini',
            name=crop_text['zucchini'][0],
            variety=crop_text['zucchini'][1],
            color='#0f766e',
            cultivation_types=['pre_cultivation'],
            growth_days=45,
            harvest_days=70,
            propagation_days=24,
            crop_family=crop_text['zucchini'][2],
            nutrient_demand='high',
            row_spacing_m=1.20,
            distance_within_row_m=0.80,
            expected_yield=Decimal('42.00'),
            harvest_method='per_plant',
            seed_rate_pre_value=1.0,
            seed_rate_pre_unit='seeds_per_plant',
            safety_pre=20,
            tkg=Decimal('120.00'),
            supplier_key='reinsaat',
            packaging_sizes=[{'size_value': 10, 'size_unit': 'seeds'}, {'size_value': 50, 'size_unit': 'seeds'}],
            germination_rate=88,
        ),
        # Field crops of the leased Lindenhof plot. Each one teaches a part of
        # the crop rotation check (docs/crop-rotation.md, "Demo cases").
        CropSpec(
            key='kartoffel',
            name=crop_text['kartoffel'][0],
            variety=crop_text['kartoffel'][1],
            color='#a16207',
            cultivation_types=['direct_sowing'],
            growth_days=100,
            harvest_days=21,
            propagation_days=None,
            crop_family=crop_text['kartoffel'][2],
            nutrient_demand='high',
            row_spacing_m=0.70,
            distance_within_row_m=0.35,
            expected_yield=Decimal('3.00'),
            harvest_method='per_sqm',
            sowing_depth_m=0.10,
            is_species=True,
            # Stricter than the Solanaceae default (3): potatoes every 5th year.
            rotation_break_years=4,
        ),
        CropSpec(
            key='erbse',
            name=crop_text['erbse'][0],
            variety=crop_text['erbse'][1],
            color='#65a30d',
            cultivation_types=['direct_sowing'],
            growth_days=75,
            harvest_days=21,
            propagation_days=None,
            crop_family=crop_text['erbse'][2],
            nutrient_demand='low',
            row_spacing_m=0.40,
            distance_within_row_m=0.05,
            expected_yield=Decimal('0.80'),
            harvest_method='per_sqm',
            sowing_depth_m=0.04,
            is_species=True,
            # Peas are self-intolerant; stricter than the Fabaceae default (3).
            rotation_break_years=5,
        ),
        CropSpec(
            key='buschbohne',
            name=crop_text['buschbohne'][0],
            variety=crop_text['buschbohne'][1],
            color='#16a34a',
            cultivation_types=['direct_sowing'],
            growth_days=60,
            harvest_days=30,
            propagation_days=None,
            crop_family=crop_text['buschbohne'][2],
            nutrient_demand='low',
            row_spacing_m=0.40,
            distance_within_row_m=0.08,
            expected_yield=Decimal('1.20'),
            harvest_method='per_sqm',
            sowing_depth_m=0.03,
            # Sown by weight (about 120 kg/ha); no supplier yet, so the seed
            # demand shows the amount next to the "assign a supplier" hint.
            seed_rate_direct_value=12.0,
            seed_rate_direct_unit='g_per_m2',
            safety_direct=10,
            tkg=Decimal('350.00'),
            is_species=True,
        ),
        CropSpec(
            key='knoblauch',
            name=crop_text['knoblauch'][0],
            variety=crop_text['knoblauch'][1],
            color='#d6d3d1',
            cultivation_types=['direct_sowing'],
            # Planted in October, harvested the following July.
            growth_days=255,
            harvest_days=14,
            propagation_days=None,
            crop_family=crop_text['knoblauch'][2],
            nutrient_demand='medium',
            row_spacing_m=0.25,
            distance_within_row_m=0.10,
            expected_yield=Decimal('0.90'),
            harvest_method='per_sqm',
            sowing_depth_m=0.04,
            is_species=True,
        ),
        CropSpec(
            key='lauch',
            name=crop_text['lauch'][0],
            variety=crop_text['lauch'][1],
            color='#4d7c0f',
            cultivation_types=['pre_cultivation'],
            growth_days=100,
            harvest_days=50,
            propagation_days=70,
            crop_family=crop_text['lauch'][2],
            nutrient_demand='high',
            row_spacing_m=0.35,
            distance_within_row_m=0.12,
            expected_yield=Decimal('3.50'),
            harvest_method='per_sqm',
            # Seeds per m² of bed (about 24 plants at this spacing plus losses
            # in the Anzucht), so the demand follows from the planned area.
            seed_rate_pre_value=30.0,
            seed_rate_pre_unit='seeds_per_m2',
            tkg=Decimal('3.00'),
            is_species=True,
        ),
        CropSpec(
            key='brokkoli',
            name=crop_text['brokkoli'][0],
            variety=crop_text['brokkoli'][1],
            color='#166534',
            cultivation_types=['pre_cultivation'],
            growth_days=70,
            harvest_days=14,
            propagation_days=35,
            crop_family=crop_text['brokkoli'][2],
            nutrient_demand='high',
            row_spacing_m=0.50,
            distance_within_row_m=0.40,
            expected_yield=Decimal('1.60'),
            harvest_method='per_sqm',
            is_species=True,
        ),
        CropSpec(
            key='rhabarber',
            name=crop_text['rhabarber'][0],
            variety=crop_text['rhabarber'][1],
            color='#8f3656',
            cultivation_types=['pre_cultivation'],
            growth_days=365,
            harvest_days=28,
            propagation_days=None,
            crop_family=crop_text['rhabarber'][2],
            nutrient_demand='medium',
            row_spacing_m=1.20,
            distance_within_row_m=1.00,
            expected_yield=Decimal('2.50'),
            harvest_method='per_sqm',
            is_species=True,
            standing_time_years=6,
        ),
        CropSpec(
            key='senf',
            name=crop_text['senf'][0],
            variety=crop_text['senf'][1],
            color='#facc15',
            cultivation_types=['direct_sowing'],
            # Green manure: sown after the main crop, worked in before winter.
            growth_days=50,
            harvest_days=None,
            propagation_days=None,
            crop_family=crop_text['senf'][2],
            nutrient_demand='',
            row_spacing_m=None,
            distance_within_row_m=None,
            expected_yield=None,
            harvest_method='',
            seed_rate_direct_value=2.0,
            seed_rate_direct_unit='g_per_m2',
            is_species=True,
        ),
        CropSpec(
            key='zuckermais',
            name=crop_text['zuckermais'][0],
            variety=crop_text['zuckermais'][1],
            color='#eab308',
            cultivation_types=['direct_sowing'],
            growth_days=85,
            harvest_days=21,
            propagation_days=None,
            crop_family=crop_text['zuckermais'][2],
            nutrient_demand='high',
            row_spacing_m=0.75,
            distance_within_row_m=0.30,
            expected_yield=Decimal('1.40'),
            harvest_method='per_sqm',
            sowing_depth_m=0.04,
            seed_rate_direct_value=6.0,
            seed_rate_direct_unit='seeds_per_m2',
            safety_direct=15,
            tkg=Decimal('150.00'),
            is_species=True,
        ),
        CropSpec(
            key='phacelia',
            name=crop_text['phacelia'][0],
            variety=crop_text['phacelia'][1],
            color='#7c3aed',
            cultivation_types=['direct_sowing'],
            growth_days=60,
            harvest_days=None,
            propagation_days=None,
            crop_family=crop_text['phacelia'][2],
            nutrient_demand='low',
            row_spacing_m=None,
            distance_within_row_m=None,
            expected_yield=None,
            harvest_method='',
            seed_rate_direct_value=1.2,
            seed_rate_direct_unit='g_per_m2',
            is_species=True,
        ),
        CropSpec(
            key='erdbeere',
            name=crop_text['erdbeere'][0],
            variety=crop_text['erdbeere'][1],
            color='#e11d48',
            cultivation_types=['pre_cultivation'],
            # Planted in August, first harvest the following June.
            growth_days=300,
            harvest_days=28,
            propagation_days=None,
            crop_family=crop_text['erdbeere'][2],
            nutrient_demand='medium',
            row_spacing_m=0.60,
            distance_within_row_m=0.30,
            expected_yield=Decimal('1.20'),
            harvest_method='per_sqm',
            is_species=True,
        ),
    ]

    crops: dict[str, Crop] = {}
    species_by_name: dict[str, CropSpecies | None] = {}
    seed_packages: list[SeedPackage] = []
    supplier_data: list[CropSupplierData] = []
    for spec in crop_specs:
        if spec.name not in species_by_name:
            species_by_name[spec.name] = find_demo_crop_species(spec.name)
        supplier = None if spec.is_species else suppliers[spec.supplier_key]
        crop = Crop.objects.create(
            name=spec.name,
            variety=spec.variety,
            crop_species=species_by_name[spec.name],
            crop_family_id=spec.crop_family,
            rotation_break_years=spec.rotation_break_years,
            life_cycle='perennial' if spec.standing_time_years else '',
            planning_type='perennial' if spec.standing_time_years else '',
            standing_time_years=spec.standing_time_years,
            nutrient_demand=spec.nutrient_demand,
            cultivation_types=spec.cultivation_types,
            cultivation_type=spec.cultivation_types[0] if spec.cultivation_types else '',
            growth_duration_days=spec.growth_days,
            harvest_duration_days=spec.harvest_days,
            propagation_duration_days=spec.propagation_days,
            harvest_method=spec.harvest_method,
            expected_yield=spec.expected_yield,
            row_spacing_m=spec.row_spacing_m,
            distance_within_row_m=spec.distance_within_row_m,
            sowing_depth_m=spec.sowing_depth_m,
            seed_rate_value=None,
            seed_rate_unit=None,
            seed_rate_direct_value=spec.seed_rate_direct_value,
            seed_rate_direct_unit=spec.seed_rate_direct_unit,
            seed_rate_pre_cultivation_value=spec.seed_rate_pre_value,
            seed_rate_pre_cultivation_unit=spec.seed_rate_pre_unit,
            sowing_calculation_safety_percent=spec.safety_general,
            sowing_calculation_safety_percent_direct=spec.safety_direct,
            sowing_calculation_safety_percent_pre_cultivation=spec.safety_pre,
            thousand_kernel_weight_g=spec.tkg,
            seeding_requirement=spec.seeding_requirement,
            seeding_requirement_type=spec.seeding_requirement_type,
            supplier=supplier,
            selected_seed_demand_supplier=supplier,
            display_color=spec.color,
            project=project,
        )
        if supplier is not None:
            supplier_data.append(CropSupplierData(
                crop=crop,
                supplier=supplier,
                supplier_name=supplier.name,
                packaging_sizes=spec.packaging_sizes or [],
                thousand_kernel_weight_g=spec.tkg,
                germination_rate=spec.germination_rate,
                project=project,
            ))
            seed_packages.extend(
                SeedPackage(
                    crop=crop,
                    project=project,
                    size_value=Decimal(str(package['size_value'])),
                    size_unit=str(package['size_unit']),
                )
                for package in spec.packaging_sizes or []
            )
        crops[spec.key] = crop

    CropSupplierData.objects.bulk_create(supplier_data)
    SeedPackage.objects.bulk_create(seed_packages)
    return crops


def _create_planting_plans(
    project: Project,
    crops: dict[str, Crop],
    beds: dict[str, Bed],
    owner: Any | None,
    *,
    language_code: str,
    current_year: int,
) -> None:
    plan_notes = DEMO_TEXT[language_code]['plan_notes']
    # Seasons are relative to today, so the history always stays inside the
    # rotation check window. The previous two seasons rotate the families
    # across the beds so the current season's plans mostly check "ok"; the
    # few exceptions are the deliberate teaching cases marked below.
    current = current_year
    three_back = current - DEMO_PAST_SEASONS
    two_back = current - 2
    last = current - 1
    plan_specs = [
        # Three seasons back: only the squash bed, so its zucchini can return
        # this season right after the Cucurbitaceae break.
        PlanSpec('zucchini', 'kuerbis', 'pre_cultivation', date(three_back, 5, 20), Decimal('16.0'), 16),
        # Two seasons back.
        PlanSpec('mangold', 'salat-1', 'pre_cultivation', date(two_back, 4, 8), Decimal('7.5'), 72),
        PlanSpec('kohlrabi', 'salat-2', 'pre_cultivation', date(two_back, 3, 10), Decimal('8.5'), 110),
        PlanSpec('karotte', 'kraeuter', 'direct_sowing', date(two_back, 3, 20), Decimal('8.0')),
        PlanSpec('gurke', 'tomate-1', 'pre_cultivation', date(two_back, 5, 8), Decimal('12.0'), 38),
        PlanSpec('salat', 'tomate-1', 'pre_cultivation', date(two_back, 9, 2), Decimal('8.5'), 95),
        PlanSpec('mangold', 'tomate-2', 'pre_cultivation', date(two_back, 4, 2), Decimal('7.5'), 72),
        PlanSpec('tomate', 'gurke', 'pre_cultivation', date(two_back, 4, 30), Decimal('14.0'), 35),
        PlanSpec('zucchini', 'karotte-1', 'pre_cultivation', date(two_back, 5, 20), Decimal('18.0'), 18),
        PlanSpec('kohlrabi', 'rote-bete', 'pre_cultivation', date(two_back, 3, 26), Decimal('14.0'), 180),
        PlanSpec('rote-bete', 'kohlrabi', 'direct_sowing', date(two_back, 4, 14), Decimal('15.0')),
        PlanSpec('karotte', 'zucchini', 'direct_sowing', date(two_back, 3, 16), Decimal('16.0')),
        PlanSpec('kohlrabi', 'reserve', 'pre_cultivation', date(two_back, 4, 1), Decimal('14.0'), 180),
        PlanSpec('kartoffel', 'kartoffel-1', 'direct_sowing', date(two_back, 4, 12), Decimal('20.0')),
        PlanSpec('karotte', 'kartoffel-2', 'direct_sowing', date(two_back, 3, 18), Decimal('20.0')),
        PlanSpec('zucchini', 'brokkoli', 'pre_cultivation', date(two_back, 5, 22), Decimal('18.0'), 18),
        PlanSpec('kartoffel', 'kohlbeet', 'direct_sowing', date(two_back, 4, 14), Decimal('20.0')),
        PlanSpec('kohlrabi', 'bohnen', 'pre_cultivation', date(two_back, 3, 28), Decimal('16.0'), 200),
        PlanSpec('salat', 'lauch', 'pre_cultivation', date(two_back, 4, 2), Decimal('12.0'), 130),
        PlanSpec('kohlrabi', 'mais', 'pre_cultivation', date(two_back, 3, 30), Decimal('16.0'), 200),
        PlanSpec('karotte', 'kuerbis', 'direct_sowing', date(two_back, 3, 20), Decimal('18.0')),
        # Previous season.
        PlanSpec('kohlrabi', 'salat-1', 'pre_cultivation', date(last, 3, 12), Decimal('8.5'), 110),
        PlanSpec(
            'karotte', 'salat-2', 'direct_sowing', date(last, 3, 15), Decimal('8.0'),
            actual_dates={'actual_sowing_date': date(last, 3, 17)},
        ),
        PlanSpec('salat', 'kraeuter', 'pre_cultivation', date(last, 3, 20), Decimal('8.5'), 95),
        PlanSpec(
            'tomate', 'tomate-1', 'pre_cultivation', date(last, 4, 28), Decimal('14.0'), 35,
            actual_dates={
                'actual_propagation_start_date': date(last, 3, 19),
                'actual_transplanting_date': date(last, 5, 2),
                'actual_harvest_start_date': date(last, 7, 10),
            },
        ),
        PlanSpec('gurke', 'tomate-2', 'pre_cultivation', date(last, 5, 12), Decimal('12.0'), 38),
        # Autumn lettuce after the cucumbers, so the tomatoes that follow on
        # this row do not come straight after another heavy feeder.
        PlanSpec('salat', 'tomate-2', 'pre_cultivation', date(last, 9, 2), Decimal('8.5'), 95),
        PlanSpec('kohlrabi', 'gurke', 'pre_cultivation', date(last, 3, 3), Decimal('14.0'), 180),
        PlanSpec('kohlrabi', 'karotte-1', 'pre_cultivation', date(last, 3, 30), Decimal('14.0'), 180),
        PlanSpec('karotte', 'rote-bete', 'direct_sowing', date(last, 3, 18), Decimal('16.0')),
        PlanSpec('zucchini', 'kohlrabi', 'pre_cultivation', date(last, 5, 22), Decimal('15.0'), 15),
        PlanSpec('rote-bete', 'zucchini', 'direct_sowing', date(last, 4, 12), Decimal('15.0')),
        PlanSpec('zucchini', 'reserve', 'pre_cultivation', date(last, 5, 24), Decimal('18.0'), 18),
        PlanSpec('karotte', 'kartoffel-1', 'direct_sowing', date(last, 3, 20), Decimal('20.0')),
        PlanSpec('zucchini', 'kartoffel-2', 'pre_cultivation', date(last, 5, 20), Decimal('18.0'), 18),
        PlanSpec('erbse', 'brokkoli', 'direct_sowing', date(last, 3, 25), Decimal('20.0')),
        PlanSpec('buschbohne', 'kohlbeet', 'direct_sowing', date(last, 5, 5), Decimal('20.0')),
        # Mustard as green manure after the beans, still a brassica (Brassicaceae).
        PlanSpec('senf', 'kohlbeet', 'direct_sowing', date(last, 8, 20), Decimal('22.0')),
        PlanSpec('erbse', 'bohnen', 'direct_sowing', date(last, 3, 20), Decimal('20.0')),
        PlanSpec('buschbohne', 'lauch', 'direct_sowing', date(last, 5, 8), Decimal('20.0')),
        # Garlic planted in October and harvested next July: it occupies the
        # bed in both years.
        PlanSpec('knoblauch', 'lauch', 'direct_sowing', date(last, 10, 12), Decimal('18.0')),
        # Companion check, bad neighbours: garlic overwinters beside this
        # season's bush beans and is harvested in July (docs/crop-companions.md).
        PlanSpec('knoblauch', 'bohnen', 'direct_sowing', date(last, 10, 14), Decimal('4.0')),
        PlanSpec('erbse', 'mais', 'direct_sowing', date(last, 3, 22), Decimal('20.0')),
        PlanSpec('buschbohne', 'kuerbis', 'direct_sowing', date(last, 5, 6), Decimal('18.0')),
        # Current season.
        # Conflict: lettuce after lettuce on the same bed. Both successions
        # are Asteraceae within the 2-year break, so they flag each other.
        # Stagger these two measured beds so the free-area walkthrough can
        # compare one with a spring planting and one still awaiting planting.
        PlanSpec('salat', 'salat-1', 'pre_cultivation', date(current, 2, 18), Decimal('8.5'), 95, plan_notes['salat_frueh']),
        PlanSpec('salat', 'salat-2', 'pre_cultivation', date(current, 3, 22), Decimal('8.5'), 95),
        PlanSpec('mangold', 'kraeuter', 'pre_cultivation', date(current, 4, 6), Decimal('7.5'), 72),
        # Accepted conflict: tomato after tomato in the polytunnel, common
        # practice there; the note carries the justification.
        PlanSpec(
            'tomate', 'tomate-1', 'pre_cultivation', date(current, 4, 25), Decimal('14.0'), 35,
            f"{plan_notes['tomate']} {plan_notes['tomate_akzeptiert']}",
            rotation_conflict_accepted=True,
        ),
        # Bought-in young plants (no Anzucht, no seed demand): they fill the
        # young-plant demand list (docs/young-plant-demand.md).
        PlanSpec('tomate', 'tomate-2', 'purchased_transplant', date(current, 5, 2), Decimal('14.0'), 35),
        PlanSpec('gurke', 'gurke', 'pre_cultivation', date(current, 5, 10), Decimal('12.0'), 38),
        # Placed rows (#1582): three rows over 20 m of the bed, generated from the
        # inherited 25 cm row and 4 cm in-row spacing (1,500 plants).
        PlanSpec(
            'karotte', 'karotte-1', 'direct_sowing', date(current, 3, 12), Decimal('15.0'),
            actual_dates={'actual_sowing_date': date(current, 3, 12)},
            layout={'kind': 'rows', 'x_m': 0.0, 'y_m': 0.0, 'width_m': 0.75, 'length_m': 20.0,
                    'direction': 'along_length', 'margin_m': None},
        ),
        # Not checkable: "Karotten 2" is newly established this season and
        # deliberately has no planting history.
        # The one plan with explicit rows; every other demo plan estimates from its area.
        PlanSpec(
            'karotte', 'karotte-2', 'direct_sowing', date(current, 5, 18), Decimal('16.0'),
            rows=(4, Decimal('10.00')),
        ),
        # A placed area (#1582): a 20 m block after the first 5 m, still estimated from its area.
        PlanSpec(
            'rote-bete', 'rote-bete', 'direct_sowing', date(current, 4, 10), Decimal('15.0'),
            layout={'kind': 'area', 'x_m': 0.0, 'y_m': 5.0, 'width_m': 0.75, 'length_m': 20.0},
        ),
        PlanSpec('kohlrabi', 'kohlrabi', 'pre_cultivation', date(current, 3, 28), Decimal('14.0'), 180),
        PlanSpec(
            'zucchini', 'zucchini', 'pre_cultivation', date(current, 5, 18), Decimal('18.0'), 18,
            actual_dates={
                'actual_propagation_start_date': date(current, 4, 26),
                'actual_transplanting_date': date(current, 5, 21),
                'actual_harvest_start_date': date(current, 6, 28),
                'recorded_harvest_end_date': date(current, 9, 25),
            },
        ),
        # Second half of the lettuce-after-lettuce conflict above.
        PlanSpec('salat', 'salat-1', 'pre_cultivation', date(current, 8, 25), Decimal('8.5'), 95, plan_notes['salat_herbst']),
        # Lindenhof: one teaching case per bed (docs/crop-rotation.md, "Demo cases").
        # Conflict from the potato's own 4-year break (potatoes two years ago).
        PlanSpec('kartoffel', 'kartoffel-1', 'direct_sowing', date(current, 4, 12), Decimal('20.0')),
        # Hint: heavy feeder (potato) right after a heavy feeder (zucchini).
        PlanSpec('kartoffel', 'kartoffel-2', 'direct_sowing', date(current, 4, 14), Decimal('20.0')),
        # Ok, no hint: the peas between zucchini and broccoli break the sequence.
        # Bought in as well, like the broccoli on "Kohlbeet" below.
        PlanSpec('brokkoli', 'brokkoli', 'purchased_transplant', date(current, 4, 20), Decimal('16.0'), 80),
        # Conflict from last year's mustard green manure (Brassicaceae default).
        PlanSpec('brokkoli', 'kohlbeet', 'purchased_transplant', date(current, 4, 22), Decimal('16.0'), 80),
        # Conflict: beans after peas, the peas' stricter 5-year break applies.
        PlanSpec('buschbohne', 'bohnen', 'direct_sowing', date(current, 5, 12), Decimal('20.0')),
        # Conflict through the garlic planted last October and harvested in July.
        PlanSpec('lauch', 'lauch', 'pre_cultivation', date(current, 7, 25), Decimal('8.0'), 190),
        # Companion check, good neighbours: carrots beside that leek. Rotation ok.
        PlanSpec('karotte', 'lauch', 'direct_sowing', date(current, 6, 20), Decimal('6.0')),
        # Not checkable: Poaceae have no rotation break. Copied into next
        # season, it follows itself (heavy feeder after heavy feeder).
        PlanSpec('zuckermais', 'mais', 'direct_sowing', date(current, 5, 15), Decimal('12.0')),
        # Ok: zucchini again after the 2-year Cucurbitaceae break.
        PlanSpec('zucchini', 'kuerbis', 'pre_cultivation', date(current, 5, 21), Decimal('16.0'), 16),
        # Not checkable: Boraginaceae have no rotation break.
        PlanSpec('phacelia', 'reserve', 'direct_sowing', date(current, 4, 18), Decimal('18.0')),
        # Not checkable: no plant family recorded for strawberries.
        PlanSpec('erdbeere', 'reserve', 'pre_cultivation', date(current, 8, 10), Decimal('16.0'), 88),
        # A small perennial strip stays in the same bed across multiple seasons.
        PlanSpec(
            'rhabarber', 'reserve', 'purchased_transplant', date(last - 1, 3, 12), Decimal('3.0'),
        ),
    ]

    author = owner if owner and getattr(owner, 'pk', None) else None
    season_for = _season_lookup(project, author)
    general_crop_index = build_general_crop_index(project.pk)
    plans: list[PlantingPlan] = []
    for spec in plan_specs:
        season = season_for(spec.planting_date)
        crop = crops[spec.crop_key]
        draft = PlantingPlan(crop=crop, planting_date=spec.planting_date)
        rows = _demo_layout_rows(draft, spec.layout) or spec.rows
        plan = PlantingPlan(
            crop=crop,
            bed=beds[spec.bed_key],
            cultivation_type=spec.cultivation_type,
            planting_date=spec.planting_date,
            clearing_date=draft.suggested_clearing_date() if crop.standing_time_years else None,
            area_usage_sqm=spec.area_usage_sqm,
            quantity=spec.quantity,
            row_count=rows[0] if rows else None,
            row_length_m=rows[1] if rows else None,
            layout=spec.layout or {},
            notes=spec.notes,
            created_by=author,
            updated_by=author,
            rotation_conflict_accepted_by=author if spec.rotation_conflict_accepted else None,
            rotation_conflict_accepted_at=timezone.now() if spec.rotation_conflict_accepted else None,
            project=project,
            season=season,
            **_reached_actual_dates(spec.actual_dates or {}),
        )
        # What save() derives for a new plan; bulk_create adds the operational dates.
        plan.initialize_planning_type(general_crop_index)
        plan.recalculate_harvest_dates(general_crop_index)
        plans.append(plan)
    PlantingPlan.objects.bulk_create(plans)


def _demo_layout_rows(
    plan: PlantingPlan, layout: dict[str, Any] | None,
) -> tuple[int, Decimal] | None:
    """The rows a placed rows layout generates, as the planting-plan API derives them (#1582)."""
    if not layout or layout['kind'] != LAYOUT_ROWS:
        return None
    rows = generate_rows(
        width_m=Decimal(str(layout['width_m'])), length_m=Decimal(str(layout['length_m'])),
        direction=layout['direction'], in_row_spacing_m=effective_in_row_spacing_m(plan),
        row_spacing_m=effective_row_spacing_m(plan),
    )
    return rows.row_count, rows.row_length_m


def _create_demo_harvests(project: Project, crops, beds, language: str, year: int) -> None:
    """Seed measured, estimated, split and unassigned records in every demo locale."""
    tomato = crops['tomate']
    tomato.default_harvest_unit = HarvestUnit.KILOGRAM
    tomato.average_harvest_piece_weight_g = Decimal('110')
    tomato.save(update_fields=['default_harvest_unit', 'average_harvest_piece_weight_g'])
    plans = PlantingPlan.objects.filter(project=project)
    first = plans.get(crop=tomato, bed=beds['tomate-1'], planting_date__year=year)
    second = plans.get(crop=tomato, bed=beds['tomate-2'], planting_date__year=year)
    rhubarb = plans.get(crop=crops['rhabarber'])
    garlic = plans.get(crop=crops['knoblauch'], bed=beds['lauch'], planting_date__year=year - 1)
    notes = {
        'de': 'Ernte aus beiden Tomatenreihen.',
        'en': 'Picked from both tomato rows.',
        'fr': 'Récolte des deux rangs de tomates.',
        'es': 'Cosecha de las dos hileras de tomate.',
        'it': 'Raccolta da entrambe le file di pomodori.',
        'pt': 'Colheita das duas linhas de tomate.',
        'nl': 'Geoogst uit beide tomatenrijen.',
    }
    batch_day = date(year, 7, 26)
    if _has_happened(batch_day):
        batch = HarvestRecord.objects.create(
            project=project, crop=tomato, date=batch_day, quantity=12,
            unit=HarvestUnit.KILOGRAM, note=notes.get(language, notes[DEMO_LANGUAGE_FALLBACK]),
        )
        HarvestAllocation.objects.bulk_create([
            HarvestAllocation(
                project=project, harvest=batch, planting_plan=first, quantity=8,
                harvested_area_sqm=5,
            ),
            HarvestAllocation(project=project, harvest=batch, planting_plan=second, quantity=3),
        ])
    for plan, day, quantity, unit, grams_per_unit in (
        (first, date(year, 8, 4), 8, HarvestUnit.PIECE, tomato.average_harvest_piece_weight_g),
        (second, date(year, 8, 5), 1800, HarvestUnit.GRAM, None),
        (garlic, date(year, 6, 28), 5, HarvestUnit.BUNCH, None),
        (rhubarb, date(year, 4, 22), Decimal('3.5'), HarvestUnit.KILOGRAM, None),
    ):
        if not _has_happened(day):
            continue
        record = HarvestRecord.objects.create(
            project=project, crop_id=plan.crop_id, date=day, quantity=quantity, unit=unit,
            grams_per_unit=grams_per_unit,
            conversion_source=HarvestConversionSource.CROP if grams_per_unit is not None else '',
        )
        HarvestAllocation.objects.create(
            project=project, harvest=record, planting_plan=plan, quantity=quantity,
        )
    unassigned_day = date(year, 8, 14)
    if _has_happened(unassigned_day):
        HarvestRecord.objects.create(
            project=project, crop=tomato, date=unassigned_day, quantity=2,
            unit=HarvestUnit.KILOGRAM,
        )
    # Two complete measured potato seasons, with a gap in the record between them.
    for offset, bed_key, amount, harvested_area in (
        (0, 'kartoffel-1', '46.75', '16.5'), (0, 'kartoffel-2', '41.75', None),
        (-2, 'kartoffel-1', '50.25', None), (-2, 'kohlbeet', '41.5', None),
    ):
        plan = plans.get(
            crop=crops['kartoffel'], bed=beds[bed_key], planting_date__year=year + offset,
        )
        day = date(year + offset, 8, 5)
        plans.filter(pk=plan.pk).update(**_reached_actual_dates({
            'actual_sowing_date': plan.planting_date + timedelta(days=2),
            'actual_harvest_start_date': day,
            'recorded_harvest_end_date': day,
        }))
        if not _has_happened(day):
            continue
        record = HarvestRecord.objects.create(
            project=project, crop_id=plan.crop_id, date=day,
            quantity=amount, unit=HarvestUnit.KILOGRAM,
        )
        HarvestAllocation.objects.create(
            project=project, harvest=record, planting_plan=plan, quantity=amount,
            harvested_area_sqm=harvested_area,
        )


def _create_demo_crop_losses(project: Project, crops, beds, language: str, year: int) -> None:
    plans = PlantingPlan.objects.filter(project=project)
    first = plans.get(crop=crops['tomate'], bed=beds['tomate-1'], planting_date__year=year)
    second = plans.get(crop=crops['tomate'], bed=beds['tomate-2'], planting_date__year=year)
    garlic = plans.get(crop=crops['knoblauch'], bed=beds['lauch'], planting_date__year=year - 1)
    notes = {
        'de': 'Die Pflanzen am Rand der Reihe waren betroffen.',
        'en': 'The plants at the end of the row were affected.',
        'fr': 'Les plants en bout de rang ont été touchés.',
        'es': 'Se vieron afectadas las plantas del extremo de la hilera.',
        'it': 'Sono state colpite le piante all’estremità della fila.',
        'pt': 'As plantas no fim da linha foram afetadas.',
        'nl': 'De planten aan het einde van de rij waren getroffen.',
    }
    losses = [
        CropLoss(
            project=project, planting_plan=first, date=date(year, 5, 25),
            loss_type=CropLossType.PARTIAL, cause=CropLossCause.FROST,
            extent_value=20, extent_unit=CropLossUnit.PERCENT,
            note=notes.get(language, notes[DEMO_LANGUAGE_FALLBACK]),
        ),
        CropLoss(
            project=project, planting_plan=first, date=date(year, 6, 21),
            loss_type=CropLossType.PARTIAL, cause=CropLossCause.PESTS,
            extent_value=3, extent_unit=CropLossUnit.PLANTS,
        ),
        CropLoss(
            project=project, planting_plan=second, date=date(year, 8, 26),
            loss_type=CropLossType.TOTAL, cause=CropLossCause.DISEASE,
        ),
        CropLoss(
            project=project, planting_plan=garlic, date=date(year, 4, 18),
            loss_type=CropLossType.PARTIAL, cause=CropLossCause.WATERLOGGING,
            extent_value=Decimal('1.5'), extent_unit=CropLossUnit.SQUARE_METRES,
        ),
    ]
    CropLoss.objects.bulk_create(
        [loss for loss in losses if _has_happened(loss.date)],
    )


def _create_demo_previous_season_reference(project: Project, crops, beds, year: int) -> None:
    carrot = crops['karotte']
    plans = PlantingPlan.objects.filter(project=project, crop=carrot)
    source = plans.get(bed=beds['salat-2'], planting_date__year=year - 1)
    plans.filter(bed=beds['karotte-2'], planting_date__year=year).update(
        copied_from_plan_id=source.pk,
    )
    plans.filter(pk=source.pk).update(**_reached_actual_dates({
        'actual_harvest_start_date': date(year - 1, 6, 28),
        'recorded_harvest_end_date': date(year - 1, 7, 15),
    }))
    for day, quantity, unit in (
        (28, 2, HarvestUnit.KILOGRAM), (29, 750, HarvestUnit.GRAM), (30, 6, HarvestUnit.BUNCH),
    ):
        if not _has_happened(date(year - 1, 6, day)):
            continue
        harvest = HarvestRecord.objects.create(
            project=project, crop=carrot, date=date(year - 1, 6, day), quantity=quantity, unit=unit,
        )
        HarvestAllocation.objects.create(
            project=project, harvest=harvest, planting_plan=source, quantity=quantity,
        )
    loss_day = date(year - 1, 4, 8)
    if _has_happened(loss_day):
        CropLoss.objects.create(
            project=project, planting_plan=source, date=loss_day,
            loss_type=CropLossType.PARTIAL, cause=CropLossCause.DROUGHT,
            extent_value=10, extent_unit=CropLossUnit.PERCENT,
        )
