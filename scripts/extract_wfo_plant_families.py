#!/usr/bin/env python3
"""Extract and validate the pinned WFO vascular plant-family catalogue.

Reads a pinned World Flora Online (WFO) Plant List ColDP archive
(``wfo_plantlist_<version>.zip``, CC0 1.0) and writes the deterministic,
validated JSON catalogue consumed by ``backend/crops/plant_families.py`` and
the Django data migration.

Usage:
    python3 scripts/extract_wfo_plant_families.py --validate
    python3 scripts/extract_wfo_plant_families.py --extract /path/to/wfo_plantlist_2026-06.zip
    python3 scripts/extract_wfo_plant_families.py --compare /path/to/wfo_plantlist_2026-06.zip
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import re
import sys
import zipfile
from collections import Counter
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT_PATH = REPO_ROOT / 'backend' / 'crops' / 'data' / 'vascular_plant_families.json'

SUPPORTED_LANGUAGES: tuple[str, ...] = ('de', 'en', 'fr', 'es', 'it', 'pt', 'nl')
BOTANICAL_FAMILY_PATTERN = re.compile(r'^[A-Z][a-z]+aceae$')

# Pinned WFO release metadata (CC0 1.0 Universal).
PINNED_SOURCE: dict[str, Any] = {
    'name': 'World Flora Online Plant List June 2026',
    'version': '2026-06',
    'publication_date': '2026-06-21',
    'doi': '10.5281/zenodo.20782718',
    'concept_doi': '10.5281/zenodo.7460141',
    'url': 'https://zenodo.org/records/20782718',
    'archive_filename': 'wfo_plantlist_2026-06.zip',
    'archive_md5': '02f989b01b8eb142ec5934bd634b3876',
    'license': 'CC0-1.0',
    'filter_rule': (
        'Accepted taxa in taxon.tsv joined with name.tsv where rank == "family" '
        'and ancestor chain includes subkingdom == "Pteridobiotina" '
        '(vascular plants: Angiosperms, Cycadophyta, Ginkgophyta, Lycopodiophyta, '
        'Pinophyta, Polypodiophyta). Excludes synonym.tsv and subkingdom Bryobiotina '
        '(Anthocerotophyta, Bryophyta, Marchantiophyta).'
    ),
}

# Higher taxonomic ranks needed to walk from family to kingdom without gaps.
HIGHER_TAXON_RANKS = frozenset({
    'code',
    'kingdom',
    'subkingdom',
    'phylum',
    'subphylum',
    'class',
    'subclass',
    'superorder',
    'order',
    'suborder',
    'family',
})

VASCULAR_SUBKINGDOM = 'Pteridobiotina'
VASCULAR_PHYLA = frozenset({
    'Angiosperms',
    'Cycadophyta',
    'Ginkgophyta',
    'Lycopodiophyta',
    'Pinophyta',
    'Polypodiophyta',
})

# The 16 original curated families from crops.0019_plant_family: preserved keys,
# rotation defaults, approved de/en labels, and reviewed fr/es/it/pt/nl labels
# from OpenFarmPlanner/crop-data (data/plant-family-names.csv).
# Note: Montiaceae omits pt because crop-data recorded scientific-label only
# rather than a verified Portuguese vernacular name.
LEGACY_FAMILY_METADATA: dict[str, dict[str, Any]] = {
    'Brassicaceae': {
        'default_rotation_break_years': 4,
        'translations': {
            'de': 'Kreuzblütler',
            'en': 'Cabbage family',
            'fr': 'Crucifères',
            'es': 'Crucíferas',
            'it': 'Brassicacee',
            'pt': 'Brassicáceas',
            'nl': 'Kruisbloemenfamilie',
        },
        'aliases': [
            'Cruciferae',
            'Kreuzblütengewächse',
            'Kreuzblütlergewächse',
            'Kohlgewächse',
            'Kreuzblüter',
            'Brassicas',
            'Brassica family',
            'Crucifers',
            'Mustard family',
        ],
    },
    'Solanaceae': {
        'default_rotation_break_years': 3,
        'translations': {
            'de': 'Nachtschattengewächse',
            'en': 'Nightshade family',
            'fr': 'Solanacées',
            'es': 'Solanáceas',
            'it': 'Solanacee',
            'pt': 'Solanáceas',
            'nl': 'Nachtschadefamilie',
        },
        'aliases': ['Nachtschatten', 'Nightshades', 'Potato family'],
    },
    'Apiaceae': {
        'default_rotation_break_years': 3,
        'translations': {
            'de': 'Doldenblütler',
            'en': 'Carrot family',
            'fr': 'Ombellifères',
            'es': 'Umbelíferas',
            'it': 'Apiacee',
            'pt': 'Apiáceas',
            'nl': 'Schermbloemenfamilie',
        },
        'aliases': [
            'Umbelliferae',
            'Doldengewächse',
            'Doldenblütengewächse',
            'Umbellifers',
            'Parsley family',
            'Celery family',
        ],
    },
    'Amaryllidaceae': {
        'default_rotation_break_years': 3,
        'translations': {
            'de': 'Lauchgewächse',
            'en': 'Onion family',
            'fr': 'Amaryllidacées',
            'es': 'Amarilidáceas',
            'it': 'Amarillidacee',
            'pt': 'Amarilidáceas',
            'nl': 'Narcisfamilie',
        },
        'aliases': [
            'Alliaceae',
            'Zwiebelgewächse',
            'Amaryllisgewächse',
            'Allium',
            'Alliums',
            'Allium family',
            'Amaryllis family',
        ],
    },
    'Fabaceae': {
        'default_rotation_break_years': 3,
        'translations': {
            'de': 'Hülsenfrüchtler',
            'en': 'Legume family',
            'fr': 'Légumineuses',
            'es': 'Leguminosas',
            'it': 'Fabacee',
            'pt': 'Leguminosas',
            'nl': 'Vlinderbloemenfamilie',
        },
        'aliases': [
            'Leguminosae',
            'Papilionaceae',
            'Leguminosen',
            'Hülsenfrüchte',
            'Schmetterlingsblütler',
            'Schmetterlingsblütengewächse',
            'Legumes',
            'Pea family',
            'Bean family',
        ],
    },
    'Amaranthaceae': {
        'default_rotation_break_years': 3,
        'translations': {
            'de': 'Fuchsschwanzgewächse',
            'en': 'Amaranth family',
            'fr': 'Amarantacées',
            'es': 'Amarantáceas',
            'it': 'Amarantacee',
            'pt': 'Amarantáceas',
            'nl': 'Amarantenfamilie',
        },
        'aliases': [],
    },
    'Cucurbitaceae': {
        'default_rotation_break_years': 2,
        'translations': {
            'de': 'Kürbisgewächse',
            'en': 'Gourd family',
            'fr': 'Cucurbitacées',
            'es': 'Cucurbitáceas',
            'it': 'Cucurbitacee',
            'pt': 'Cucurbitáceas',
            'nl': 'Komkommerfamilie',
        },
        'aliases': ['Cucurbits', 'Cucumber family', 'Squash family', 'Pumpkin family'],
    },
    'Asteraceae': {
        'default_rotation_break_years': 2,
        'translations': {
            'de': 'Korbblütler',
            'en': 'Daisy family',
            'fr': 'Composées',
            'es': 'Compuestas',
            'it': 'Asteracee',
            'pt': 'Asteráceas',
            'nl': 'Asterfamilie',
        },
        'aliases': [
            'Compositae',
            'Korbblütengewächse',
            'Composites',
            'Aster family',
            'Sunflower family',
        ],
    },
    'Poaceae': {
        'default_rotation_break_years': None,
        'translations': {
            'de': 'Süßgräser',
            'en': 'Grass family',
            'fr': 'Graminées',
            'es': 'Gramíneas',
            'it': 'Graminacee',
            'pt': 'Poáceas',
            'nl': 'Grassenfamilie',
        },
        'aliases': ['Gramineae', 'Gräser', 'Grasses'],
    },
    'Lamiaceae': {
        'default_rotation_break_years': None,
        'translations': {
            'de': 'Lippenblütler',
            'en': 'Mint family',
            'fr': 'Labiatacées',
            'es': 'Labiadas',
            'it': 'Labiate',
            'pt': 'Lamiáceas',
            'nl': 'Lipbloemenfamilie',
        },
        'aliases': ['Labiatae', 'Lippenblütengewächse'],
    },
    'Caprifoliaceae': {
        'default_rotation_break_years': None,
        'translations': {
            'de': 'Geißblattgewächse (Feldsalat)',
            'en': "Honeysuckle family (lamb's lettuce)",
            'fr': 'Caprifoliacées',
            'es': 'Caprifoliáceas',
            'it': 'Caprifogliacee',
            'pt': 'Caprifoliáceas',
            'nl': 'Kamperfoeliefamilie',
        },
        'aliases': [
            'Valerianaceae',
            'Geißblattgewächse',
            'Baldriangewächse',
            'Honeysuckle family',
            'Valerian family',
        ],
    },
    'Boraginaceae': {
        'default_rotation_break_years': None,
        'translations': {
            'de': 'Raublattgewächse',
            'en': 'Borage family',
            'fr': 'Borraginacées',
            'es': 'Boragináceas',
            'it': 'Boraginacee',
            'pt': 'Boragináceas',
            'nl': 'Ruwbladigenfamilie',
        },
        'aliases': ['Borretschgewächse'],
    },
    'Polygonaceae': {
        'default_rotation_break_years': None,
        'translations': {
            'de': 'Knöterichgewächse',
            'en': 'Knotweed family',
            'fr': 'Polygonacées',
            'es': 'Poligonáceas',
            'it': 'Poligonacee',
            'pt': 'Poligonáceas',
            'nl': 'Duizendknoopfamilie',
        },
        'aliases': ['Buckwheat family'],
    },
    'Malvaceae': {
        'default_rotation_break_years': None,
        'translations': {
            'de': 'Malvengewächse',
            'en': 'Mallow family',
            'fr': 'Malvacées',
            'es': 'Malváceas',
            'it': 'Malvacee',
            'pt': 'Malváceas',
            'nl': 'Kaasjeskruidfamilie',
        },
        'aliases': [],
    },
    'Montiaceae': {
        'default_rotation_break_years': None,
        'translations': {
            'de': 'Quellkrautgewächse',
            'en': "Miner's lettuce family",
            'fr': 'Montiacées',
            'es': 'Montiáceas',
            'it': 'Montiacee',
            'nl': 'Bronkruidfamilie',
        },
        'aliases': ['Montia family'],
    },
    'Tropaeolaceae': {
        'default_rotation_break_years': None,
        'translations': {
            'de': 'Kapuzinerkressengewächse',
            'en': 'Nasturtium family',
            'fr': 'Tropaeolacées',
            'es': 'Tropeoláceas',
            'it': 'Tropeolacee',
            'pt': 'Tropeoláceas',
            'nl': 'Klimkersfamilie',
        },
        'aliases': [],
    },
}

# Families prioritized in initial selector choices: the 16 original curated
# families plus common horticultural vegetable, fruit, berry, and herb families.
COMMON_FAMILIES: frozenset[str] = frozenset({
    *LEGACY_FAMILY_METADATA.keys(),
    'Aizoaceae',
    'Asparagaceae',
    'Chenopodiaceae',
    'Convolvulaceae',
    'Ericaceae',
    'Grossulariaceae',
    'Portulacaceae',
    'Rosaceae',
    'Vitaceae',
})

# Attested factual botanical vernacular labels for relevant horticultural,
# agricultural, orchard, herb, gymnosperm, fern, and lycophyte families.
# Languages without a verified vernacular name are omitted so the UI displays
# the scientific family name cleanly instead of inventing a suffix or falling
# back to English.
ATTESTED_FAMILY_METADATA: dict[str, dict[str, Any]] = {
    'Actinidiaceae': {
        'translations': {
            'de': 'Strahlengriffelgewächse',
            'en': 'Kiwifruit family',
            'fr': 'Actinidiacées',
            'es': 'Actinidiáceas',
            'it': 'Actinidiacee',
            'pt': 'Actinidiáceas',
        },
    },
    'Aizoaceae': {
        'translations': {
            'de': 'Mittagsblumengewächse',
            'en': 'Ice plant family',
            'fr': 'Aizoacées',
            'es': 'Aizoáceas',
            'it': 'Aizoacee',
            'pt': 'Aizoáceas',
            'nl': 'IJskruidfamilie',
        },
        'aliases': ['Tetragoniaceae', 'Eiskrautgewächse', 'Fig-marigold family'],
    },
    'Anacardiaceae': {
        'translations': {
            'de': 'Sumachgewächse',
            'en': 'Cashew family',
            'fr': 'Anacardiacées',
            'es': 'Anacardiáceas',
            'it': 'Anacardiacee',
            'pt': 'Anacardiáceas',
            'nl': 'Pruikenboomfamilie',
        },
    },
    'Apocynaceae': {
        'translations': {
            'de': 'Hundsgiftgewächse',
            'en': 'Dogbane family',
            'fr': 'Apocynacées',
            'es': 'Apocináceas',
            'it': 'Apocinacee',
            'pt': 'Apocináceas',
            'nl': 'Maagdenpalmfamilie',
        },
    },
    'Araceae': {
        'translations': {
            'de': 'Aronstabgewächse',
            'en': 'Arum family',
            'fr': 'Aracées',
            'es': 'Aráceas',
            'it': 'Aracee',
            'pt': 'Aráceas',
            'nl': 'Aronskelkfamilie',
        },
    },
    'Araliaceae': {
        'translations': {
            'de': 'Araliengewächse',
            'en': 'Ivy family',
            'fr': 'Araliacées',
            'es': 'Araliáceas',
            'it': 'Araliacee',
            'pt': 'Araliáceas',
            'nl': 'Klimopfamilie',
        },
    },
    'Arecaceae': {
        'translations': {
            'de': 'Palmengewächse',
            'en': 'Palm family',
            'fr': 'Arécacées',
            'es': 'Arecáceas',
            'it': 'Arecacee',
            'pt': 'Arecáceas',
            'nl': 'Palmenfamilie',
        },
        'aliases': ['Palmae'],
    },
    'Asparagaceae': {
        'translations': {
            'de': 'Spargelgewächse',
            'en': 'Asparagus family',
            'fr': 'Asparagacées',
            'es': 'Asparagáceas',
            'it': 'Asparagacee',
            'pt': 'Asparagáceas',
            'nl': 'Aspergefamilie',
        },
    },
    'Aspleniaceae': {
        'translations': {
            'de': 'Streifenfarngewächse',
            'en': 'Spleenwort family',
            'fr': 'Aspléniacées',
            'es': 'Aspleniáceas',
            'it': 'Aspleniacee',
            'pt': 'Aspleniáceas',
            'nl': 'Streepvarenfamilie',
        },
    },
    'Basellaceae': {
        'translations': {
            'de': 'Basellgewächse',
            'en': 'Basella family',
            'fr': 'Basellacées',
            'es': 'Baseláceas',
            'it': 'Basellacee',
            'pt': 'Baseláceas',
        },
    },
    'Berberidaceae': {
        'translations': {
            'de': 'Berberitzengewächse',
            'en': 'Barberry family',
            'fr': 'Berbéridacées',
            'es': 'Berberidáceas',
            'it': 'Berberidacee',
            'pt': 'Berberidáceas',
            'nl': 'Zuurbesfamilie',
        },
    },
    'Betulaceae': {
        'translations': {
            'de': 'Birkengewächse',
            'en': 'Birch family',
            'fr': 'Bétulacées',
            'es': 'Betuláceas',
            'it': 'Betulacee',
            'pt': 'Betuláceas',
            'nl': 'Berkenfamilie',
        },
    },
    'Bromeliaceae': {
        'translations': {
            'de': 'Bromeliengewächse',
            'en': 'Bromeliad family',
            'fr': 'Broméliacées',
            'es': 'Bromeliáceas',
            'it': 'Bromeliacee',
            'pt': 'Bromeliáceas',
            'nl': 'Bromeliafamilie',
        },
    },
    'Cactaceae': {
        'translations': {
            'de': 'Kakteengewächse',
            'en': 'Cactus family',
            'fr': 'Cactacées',
            'es': 'Cactáceas',
            'it': 'Cactacee',
            'pt': 'Cactáceas',
            'nl': 'Cactusfamilie',
        },
    },
    'Cannabaceae': {
        'translations': {
            'de': 'Hanfgewächse',
            'en': 'Hemp family',
            'fr': 'Cannabacées',
            'es': 'Cannabáceas',
            'it': 'Cannabacee',
            'pt': 'Canabáceas',
            'nl': 'Hennepfamilie',
        },
    },
    'Caryophyllaceae': {
        'translations': {
            'de': 'Nelkengewächse',
            'en': 'Pink family',
            'fr': 'Caryophyllacées',
            'es': 'Cariofiláceas',
            'it': 'Cariofillacee',
            'pt': 'Cariofiláceas',
            'nl': 'Anjerfamilie',
        },
    },
    'Chenopodiaceae': {
        'translations': {
            'de': 'Gänsefußgewächse',
            'en': 'Goosefoot family',
            'fr': 'Chénopodiacées',
            'es': 'Quenopodiáceas',
            'it': 'Chenopodiacee',
            'pt': 'Quenopodiáceas',
            'nl': 'Ganzenvoetfamilie',
        },
        'aliases': ['Chenopods'],
    },
    'Cistaceae': {
        'translations': {
            'de': 'Zistrosengewächse',
            'en': 'Rockrose family',
            'fr': 'Cistacées',
            'es': 'Cistáceas',
            'it': 'Cistacee',
            'pt': 'Cistáceas',
            'nl': 'Zonneroosjesfamilie',
        },
    },
    'Convolvulaceae': {
        'translations': {
            'de': 'Windengewächse',
            'en': 'Bindweed family',
            'fr': 'Convolvulacées',
            'es': 'Convolvuláceas',
            'it': 'Convolvulacee',
            'pt': 'Convolvuláceas',
            'nl': 'Windefamilie',
        },
        'aliases': ['Morning glory family'],
    },
    'Cornaceae': {
        'translations': {
            'de': 'Hartriegelgewächse',
            'en': 'Dogwood family',
            'fr': 'Cornacées',
            'es': 'Cornáceas',
            'it': 'Cornacee',
            'pt': 'Cornáceas',
            'nl': 'Kornoeljefamilie',
        },
    },
    'Crassulaceae': {
        'translations': {
            'de': 'Dickblattgewächse',
            'en': 'Stonecrop family',
            'fr': 'Crassulacées',
            'es': 'Crasuláceas',
            'it': 'Crassulacee',
            'pt': 'Crassuláceas',
            'nl': 'Vetplantenfamilie',
        },
    },
    'Cupressaceae': {
        'translations': {
            'de': 'Zypressengewächse',
            'en': 'Cypress family',
            'fr': 'Cupressacées',
            'es': 'Cupresáceas',
            'it': 'Cupressacee',
            'pt': 'Cupressáceas',
            'nl': 'Cipresfamilie',
        },
    },
    'Cyperaceae': {
        'translations': {
            'de': 'Sauergrasgewächse',
            'en': 'Sedge family',
            'fr': 'Cypéracées',
            'es': 'Ciperáceas',
            'it': 'Ciperacee',
            'pt': 'Ciperáceas',
            'nl': 'Cypergrassenfamilie',
        },
    },
    'Dioscoreaceae': {
        'translations': {
            'de': 'Yamswurzelgewächse',
            'en': 'Yam family',
            'fr': 'Dioscoréacées',
            'es': 'Dioscoreáceas',
            'it': 'Dioscoreacee',
            'pt': 'Dioscoreáceas',
            'nl': 'Yamfamilie',
        },
    },
    'Dryopteridaceae': {
        'translations': {
            'de': 'Wurmfarngewächse',
            'en': 'Wood fern family',
            'fr': 'Dryoptéridacées',
            'es': 'Driopteridáceas',
            'it': 'Driopteridacee',
            'pt': 'Driopteridáceas',
            'nl': 'Niervarenfamilie',
        },
    },
    'Ebenaceae': {
        'translations': {
            'de': 'Ebenholzgewächse',
            'en': 'Ebony family',
            'fr': 'Ébénacées',
            'es': 'Ebenáceas',
            'it': 'Ebenacee',
            'pt': 'Ebenáceas',
        },
    },
    'Elaeagnaceae': {
        'translations': {
            'de': 'Ölweidengewächse',
            'en': 'Oleaster family',
            'fr': 'Éléagnacées',
            'es': 'Eleagnáceas',
            'it': 'Eleagnacee',
            'pt': 'Eleagnáceas',
            'nl': 'Duindoornfamilie',
        },
    },
    'Equisetaceae': {
        'translations': {
            'de': 'Schachtelhalmgewächse',
            'en': 'Horsetail family',
            'fr': 'Équisétacées',
            'es': 'Equisetáceas',
            'it': 'Equisetacee',
            'pt': 'Equisetáceas',
            'nl': 'Paardenstaartfamilie',
        },
    },
    'Ericaceae': {
        'translations': {
            'de': 'Heidekrautgewächse',
            'en': 'Heath family',
            'fr': 'Éricacées',
            'es': 'Ericáceas',
            'it': 'Ericacee',
            'pt': 'Ericáceas',
            'nl': 'Heidefamilie',
        },
    },
    'Euphorbiaceae': {
        'translations': {
            'de': 'Wolfsmilchgewächse',
            'en': 'Spurge family',
            'fr': 'Euphorbiacées',
            'es': 'Euforbiáceas',
            'it': 'Euforbiacee',
            'pt': 'Euforbiáceas',
            'nl': 'Wolfsmelkfamilie',
        },
    },
    'Fagaceae': {
        'translations': {
            'de': 'Buchengewächse',
            'en': 'Beech family',
            'fr': 'Fagacées',
            'es': 'Fagáceas',
            'it': 'Fagacee',
            'pt': 'Fagáceas',
            'nl': 'Napjesdragersfamilie',
        },
    },
    'Gentianaceae': {
        'translations': {
            'de': 'Enziangewächse',
            'en': 'Gentian family',
            'fr': 'Gentianacées',
            'es': 'Gencianáceas',
            'it': 'Genzianacee',
            'pt': 'Gencianáceas',
            'nl': 'Gentiaanfamilie',
        },
    },
    'Geraniaceae': {
        'translations': {
            'de': 'Storchschnabelgewächse',
            'en': 'Geranium family',
            'fr': 'Géraniacées',
            'es': 'Geraniáceas',
            'it': 'Geraniacee',
            'pt': 'Geraniáceas',
            'nl': 'Ooievaarsbekfamilie',
        },
    },
    'Ginkgoaceae': {
        'translations': {
            'de': 'Ginkgogewächse',
            'en': 'Ginkgo family',
            'fr': 'Ginkgoacées',
            'es': 'Ginkgoáceas',
            'it': 'Ginkgoacee',
            'pt': 'Ginkgoáceas',
            'nl': 'Ginkgofamilie',
        },
    },
    'Grossulariaceae': {
        'translations': {
            'de': 'Stachelbeergewächse',
            'en': 'Gooseberry family',
            'fr': 'Grossulariacées',
            'es': 'Grosulariáceas',
            'it': 'Grossulariacee',
            'pt': 'Grossulariáceas',
            'nl': 'Ribesfamilie',
        },
    },
    'Hypericaceae': {
        'translations': {
            'de': 'Johanniskrautgewächse',
            'en': "St John's wort family",
            'fr': 'Hypéricacées',
            'es': 'Hipericáceas',
            'it': 'Ipericacee',
            'pt': 'Hipericáceas',
            'nl': 'Hertshooifamilie',
        },
    },
    'Iridaceae': {
        'translations': {
            'de': 'Schwertliliengewächse',
            'en': 'Iris family',
            'fr': 'Iridacées',
            'es': 'Iridáceas',
            'it': 'Iridacee',
            'pt': 'Iridáceas',
            'nl': 'Lissenfamilie',
        },
    },
    'Juglandaceae': {
        'translations': {
            'de': 'Walnussgewächse',
            'en': 'Walnut family',
            'fr': 'Juglandacées',
            'es': 'Juglandáceas',
            'it': 'Juglandacee',
            'pt': 'Juglandáceas',
            'nl': 'Okkernootfamilie',
        },
    },
    'Lauraceae': {
        'translations': {
            'de': 'Lorbeergewächse',
            'en': 'Laurel family',
            'fr': 'Lauracées',
            'es': 'Lauráceas',
            'it': 'Lauracee',
            'pt': 'Lauráceas',
            'nl': 'Laurierfamilie',
        },
    },
    'Liliaceae': {
        'translations': {
            'de': 'Liliengewächse',
            'en': 'Lily family',
            'fr': 'Liliacées',
            'es': 'Liliáceas',
            'it': 'Liliacee',
            'pt': 'Liliáceas',
            'nl': 'Leliefamilie',
        },
    },
    'Linaceae': {
        'translations': {
            'de': 'Leingewächse',
            'en': 'Flax family',
            'fr': 'Linacées',
            'es': 'Lináceas',
            'it': 'Linacee',
            'pt': 'Lináceas',
            'nl': 'Vlasfamilie',
        },
    },
    'Lycopodiaceae': {
        'translations': {
            'de': 'Bärlappgewächse',
            'en': 'Clubmoss family',
            'fr': 'Lycopodiacées',
            'es': 'Licopodiáceas',
            'it': 'Licopodiacee',
            'pt': 'Licopodiáceas',
            'nl': 'Wolfsklauwfamilie',
        },
    },
    'Lythraceae': {
        'translations': {
            'de': 'Weiderichgewächse',
            'en': 'Loosestrife family',
            'fr': 'Lythracées',
            'es': 'Litráceas',
            'it': 'Litracee',
            'pt': 'Litráceas',
            'nl': 'Kattenstaartfamilie',
        },
    },
    'Moraceae': {
        'translations': {
            'de': 'Maulbeergewächse',
            'en': 'Mulberry family',
            'fr': 'Moracées',
            'es': 'Moráceas',
            'it': 'Moracee',
            'pt': 'Moráceas',
            'nl': 'Moerbeifamilie',
        },
    },
    'Musaceae': {
        'translations': {
            'de': 'Bananengewächse',
            'en': 'Banana family',
            'fr': 'Musacées',
            'es': 'Musáceas',
            'it': 'Musacee',
            'pt': 'Musáceas',
            'nl': 'Bananenfamilie',
        },
    },
    'Myrtaceae': {
        'translations': {
            'de': 'Myrtengewächse',
            'en': 'Myrtle family',
            'fr': 'Myrtacées',
            'es': 'Mirtáceas',
            'it': 'Mirtacee',
            'pt': 'Mirtáceas',
            'nl': 'Mirtefamilie',
        },
    },
    'Oleaceae': {
        'translations': {
            'de': 'Ölbaumgewächse',
            'en': 'Olive family',
            'fr': 'Oléacées',
            'es': 'Oleáceas',
            'it': 'Oleacee',
            'pt': 'Oleáceas',
            'nl': 'Olijffamilie',
        },
    },
    'Onagraceae': {
        'translations': {
            'de': 'Nachtkerzengewächse',
            'en': 'Evening primrose family',
            'fr': 'Onagracées',
            'es': 'Onagráceas',
            'it': 'Onagracee',
            'pt': 'Onagráceas',
            'nl': 'Teunisbloemfamilie',
        },
    },
    'Orchidaceae': {
        'translations': {
            'de': 'Orchideen',
            'en': 'Orchid family',
            'fr': 'Orchidacées',
            'es': 'Orquidáceas',
            'it': 'Orchidacee',
            'pt': 'Orquidáceas',
            'nl': 'Orchideeënfamilie',
        },
    },
    'Osmundaceae': {
        'translations': {
            'de': 'Königsfarngewächse',
            'en': 'Royal fern family',
            'fr': 'Osmondacées',
            'es': 'Osmundáceas',
            'it': 'Osmundacee',
            'pt': 'Osmundáceas',
            'nl': 'Koningsvarenfamilie',
        },
    },
    'Oxalidaceae': {
        'translations': {
            'de': 'Sauerkleegewächse',
            'en': 'Wood sorrel family',
            'fr': 'Oxalidacées',
            'es': 'Oxalidáceas',
            'it': 'Ossalidacee',
            'pt': 'Oxalidáceas',
            'nl': 'Klaverzuringfamilie',
        },
    },
    'Papaveraceae': {
        'translations': {
            'de': 'Mohngewächse',
            'en': 'Poppy family',
            'fr': 'Papavéracées',
            'es': 'Papaveráceas',
            'it': 'Papaveracee',
            'pt': 'Papaveráceas',
            'nl': 'Papaverfamilie',
        },
    },
    'Passifloraceae': {
        'translations': {
            'de': 'Passionsblumengewächse',
            'en': 'Passionflower family',
            'fr': 'Passifloracées',
            'es': 'Pasifloráceas',
            'it': 'Passifloracee',
            'pt': 'Passifloráceas',
            'nl': 'Passiebloemfamilie',
        },
    },
    'Pedaliaceae': {
        'translations': {
            'de': 'Sesamgewächse',
            'en': 'Sesame family',
            'fr': 'Pédaliacées',
            'es': 'Pedaliáceas',
            'it': 'Pedaliacee',
            'pt': 'Pedaliáceas',
            'nl': 'Sesamfamilie',
        },
    },
    'Pinaceae': {
        'translations': {
            'de': 'Kieferngewächse',
            'en': 'Pine family',
            'fr': 'Pinacées',
            'es': 'Pináceas',
            'it': 'Pinacee',
            'pt': 'Pináceas',
            'nl': 'Dennenfamilie',
        },
    },
    'Plantaginaceae': {
        'translations': {
            'de': 'Wegerichgewächse',
            'en': 'Plantain family',
            'fr': 'Plantaginacées',
            'es': 'Plantagináceas',
            'it': 'Plantaginacee',
            'pt': 'Plantagináceas',
            'nl': 'Weegbreefamilie',
        },
    },
    'Polypodiaceae': {
        'translations': {
            'de': 'Tüpfelfarngewächse',
            'en': 'Polypody family',
            'fr': 'Polypodiacées',
            'es': 'Polipodiáceas',
            'it': 'Polipodiacee',
            'pt': 'Polipodiáceas',
            'nl': 'Eikvarenfamilie',
        },
    },
    'Portulacaceae': {
        'translations': {
            'de': 'Portulakgewächse',
            'en': 'Purslane family',
            'fr': 'Portulacacées',
            'es': 'Portulacáceas',
            'it': 'Portulacacee',
            'pt': 'Portulacáceas',
            'nl': 'Posteleinfamilie',
        },
    },
    'Primulaceae': {
        'translations': {
            'de': 'Primelgewächse',
            'en': 'Primrose family',
            'fr': 'Primulacées',
            'es': 'Primuláceas',
            'it': 'Primulacee',
            'pt': 'Primuláceas',
            'nl': 'Sleutelbloemfamilie',
        },
    },
    'Pteridaceae': {
        'translations': {
            'de': 'Saumfarngewächse',
            'en': 'Brake fern family',
            'fr': 'Ptéridacées',
            'es': 'Pteridáceas',
            'it': 'Pteridacee',
            'pt': 'Pteridáceas',
            'nl': 'Lintvarenfamilie',
        },
    },
    'Ranunculaceae': {
        'translations': {
            'de': 'Hahnenfußgewächse',
            'en': 'Buttercup family',
            'fr': 'Renonculacées',
            'es': 'Ranunculáceas',
            'it': 'Ranuncolacee',
            'pt': 'Ranunculáceas',
            'nl': 'Ranonkelfamilie',
        },
    },
    'Rhamnaceae': {
        'translations': {
            'de': 'Kreuzdorngewächse',
            'en': 'Buckthorn family',
            'fr': 'Rhamnacées',
            'es': 'Ramnáceas',
            'it': 'Ramnacee',
            'pt': 'Ramnáceas',
            'nl': 'Wegedoornfamilie',
        },
    },
    'Rosaceae': {
        'translations': {
            'de': 'Rosengewächse',
            'en': 'Rose family',
            'fr': 'Rosacées',
            'es': 'Rosáceas',
            'it': 'Rosacee',
            'pt': 'Rosáceas',
            'nl': 'Rozenfamilie',
        },
    },
    'Rubiaceae': {
        'translations': {
            'de': 'Rötegewächse',
            'en': 'Madder family',
            'fr': 'Rubiacées',
            'es': 'Rubiáceas',
            'it': 'Rubiacee',
            'pt': 'Rubiáceas',
            'nl': 'Sterbladigenfamilie',
        },
    },
    'Rutaceae': {
        'translations': {
            'de': 'Rautengewächse',
            'en': 'Citrus family',
            'fr': 'Rutacées',
            'es': 'Rutáceas',
            'it': 'Rutacee',
            'pt': 'Rutáceas',
            'nl': 'Wijnruitfamilie',
        },
    },
    'Salicaceae': {
        'translations': {
            'de': 'Weidengewächse',
            'en': 'Willow family',
            'fr': 'Salicacées',
            'es': 'Salicáceas',
            'it': 'Salicacee',
            'pt': 'Salicáceas',
            'nl': 'Wilgenfamilie',
        },
    },
    'Sapindaceae': {
        'translations': {
            'de': 'Seifenbaumgewächse',
            'en': 'Soapberry family',
            'fr': 'Sapindacées',
            'es': 'Sapindáceas',
            'it': 'Sapindacee',
            'pt': 'Sapindáceas',
            'nl': 'Zeepboomfamilie',
        },
    },
    'Saxifragaceae': {
        'translations': {
            'de': 'Steinbrechgewächse',
            'en': 'Saxifrage family',
            'fr': 'Saxifragacées',
            'es': 'Saxifragáceas',
            'it': 'Sassifragacee',
            'pt': 'Saxifragáceas',
            'nl': 'Steenbreekfamilie',
        },
    },
    'Taxaceae': {
        'translations': {
            'de': 'Eibengewächse',
            'en': 'Yew family',
            'fr': 'Taxacées',
            'es': 'Taxáceas',
            'it': 'Taxacee',
            'pt': 'Taxáceas',
            'nl': 'Taxusfamilie',
        },
    },
    'Theaceae': {
        'translations': {
            'de': 'Teestrauchgewächse',
            'en': 'Tea family',
            'fr': 'Théacées',
            'es': 'Teáceas',
            'it': 'Teacee',
            'pt': 'Teáceas',
        },
    },
    'Ulmaceae': {
        'translations': {
            'de': 'Ulmengewächse',
            'en': 'Elm family',
            'fr': 'Ulmacées',
            'es': 'Ulmáceas',
            'it': 'Ulmacee',
            'pt': 'Ulmáceas',
            'nl': 'Iepenfamilie',
        },
    },
    'Urticaceae': {
        'translations': {
            'de': 'Brennnesselgewächse',
            'en': 'Nettle family',
            'fr': 'Urticacées',
            'es': 'Urticáceas',
            'it': 'Urticacee',
            'pt': 'Urticáceas',
            'nl': 'Brandnetelfamilie',
        },
    },
    'Verbenaceae': {
        'translations': {
            'de': 'Eisenkrautgewächse',
            'en': 'Verbena family',
            'fr': 'Verbénacées',
            'es': 'Verbenáceas',
            'it': 'Verbenacee',
            'pt': 'Verbenáceas',
            'nl': 'IJzerhardfamilie',
        },
    },
    'Viburnaceae': {
        'translations': {
            'de': 'Moschuskrautgewächse',
            'en': 'Moschatel family',
            'fr': 'Viburnacées',
            'es': 'Viburnáceas',
            'it': 'Viburnacee',
            'nl': 'Muskuskruidfamilie',
        },
        'aliases': ['Adoxaceae'],
    },
    'Violaceae': {
        'translations': {
            'de': 'Veilchengewächse',
            'en': 'Violet family',
            'fr': 'Violacées',
            'es': 'Violáceas',
            'it': 'Violacee',
            'pt': 'Violáceas',
            'nl': 'Viooltjesfamilie',
        },
    },
    'Vitaceae': {
        'translations': {
            'de': 'Weinrebengewächse',
            'en': 'Grape family',
            'fr': 'Vitacées',
            'es': 'Vitáceas',
            'it': 'Vitacee',
            'pt': 'Vitáceas',
            'nl': 'Wijnstokfamilie',
        },
    },
    'Zingiberaceae': {
        'translations': {
            'de': 'Ingwergewächse',
            'en': 'Ginger family',
            'fr': 'Zingibéracées',
            'es': 'Zingiberáceas',
            'it': 'Zingiberacee',
            'pt': 'Zingiberáceas',
            'nl': 'Gemberfamilie',
        },
    },
}


def compute_md5(path: Path) -> str:
    digest = hashlib.md5()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def extract_wfo_vascular_families(zip_path: Path) -> list[dict[str, str]]:
    """Return sorted accepted vascular plant families from a WFO ColDP archive."""
    with zipfile.ZipFile(zip_path) as archive:
        names_by_id: dict[str, dict[str, str]] = {}
        with archive.open('name.tsv') as handle:
            reader = csv.DictReader(io.TextIOWrapper(handle, encoding='utf-8'), delimiter='\t')
            for row in reader:
                rank = (row.get('rank') or '').strip().lower()
                if rank in HIGHER_TAXON_RANKS:
                    names_by_id[row['ID']] = {
                        'scientificName': (row.get('scientificName') or '').strip(),
                        'rank': rank,
                    }

        taxa_by_id: dict[str, dict[str, str]] = {}
        with archive.open('taxon.tsv') as handle:
            reader = csv.DictReader(io.TextIOWrapper(handle, encoding='utf-8'), delimiter='\t')
            for row in reader:
                name_entry = names_by_id.get(row['nameID'])
                if name_entry is None:
                    continue
                taxa_by_id[row['ID']] = {
                    'id': row['ID'].strip(),
                    'parentID': (row.get('parentID') or '').strip(),
                    'name': name_entry['scientificName'],
                    'rank': name_entry['rank'],
                }

    vascular: list[dict[str, str]] = []
    for taxon in taxa_by_id.values():
        if taxon['rank'] != 'family':
            continue
        ancestors: list[dict[str, str]] = []
        current_id = taxon['id']
        seen: set[str] = set()
        while current_id and current_id not in seen:
            seen.add(current_id)
            node = taxa_by_id.get(current_id)
            if node is None:
                break
            ancestors.append(node)
            current_id = node['parentID']

        subkingdom = next((n['name'] for n in ancestors if n['rank'] == 'subkingdom'), '')
        if subkingdom != VASCULAR_SUBKINGDOM:
            continue
        phylum = next((n['name'] for n in ancestors if n['rank'] == 'phylum'), '')
        vascular.append({
            'botanical_name': taxon['name'],
            'wfo_id': taxon['id'],
            'phylum': phylum,
        })

    vascular.sort(key=lambda entry: entry['botanical_name'])
    return vascular


def build_catalogue_payload(wfo_families: list[dict[str, str]]) -> dict[str, Any]:
    counts_by_phylum = dict(sorted(Counter(item['phylum'] for item in wfo_families).items()))
    entries: list[dict[str, Any]] = []
    for item in wfo_families:
        botanical_name = item['botanical_name']
        legacy = LEGACY_FAMILY_METADATA.get(botanical_name)
        attested = ATTESTED_FAMILY_METADATA.get(botanical_name)
        meta = legacy or attested or {}
        entry: dict[str, Any] = {
            'botanical_name': botanical_name,
            'wfo_id': item['wfo_id'],
            'phylum': item['phylum'],
            'common': botanical_name in COMMON_FAMILIES,
            'default_rotation_break_years': (
                legacy['default_rotation_break_years'] if legacy is not None else None
            ),
            'translations': dict(meta.get('translations', {})),
        }
        aliases = list(meta.get('aliases', ()))
        if aliases:
            entry['aliases'] = aliases
        entries.append(entry)

    return {
        'source': {
            **PINNED_SOURCE,
            'counts_by_phylum': counts_by_phylum,
            'total_families': len(entries),
        },
        'families': entries,
    }


def _normalize_label(value: str) -> str:
    umlauts = str.maketrans({'ä': 'ae', 'ö': 'oe', 'ü': 'ue'})
    text = ' '.join(value.split()).casefold().translate(umlauts)
    return text.strip('"\'„“”‚‘’`.:-–— ')


def _validate_family_entry(
    entry: dict[str, Any],
    seen_names: set[str],
    seen_wfo_ids: set[str],
    phylum_counts: Counter[str],
    alias_owner: dict[str, str],
) -> list[str]:
    errors: list[str] = []
    name = entry.get('botanical_name')
    if not isinstance(name, str) or not BOTANICAL_FAMILY_PATTERN.fullmatch(name):
        return [f'Invalid botanical_name: {name!r}']
    if name in seen_names:
        errors.append(f'Duplicate botanical_name: {name!r}')
    seen_names.add(name)

    wfo_id = entry.get('wfo_id')
    if not isinstance(wfo_id, str) or not wfo_id.startswith('wfo-'):
        errors.append(f'{name}: invalid wfo_id {wfo_id!r}')
    elif wfo_id in seen_wfo_ids:
        errors.append(f'{name}: duplicate wfo_id {wfo_id!r}')
    else:
        seen_wfo_ids.add(wfo_id)

    phylum = entry.get('phylum')
    if phylum not in VASCULAR_PHYLA:
        errors.append(f'{name}: unexpected phylum {phylum!r}')
    else:
        phylum_counts[phylum] += 1

    default_break = entry.get('default_rotation_break_years')
    if name not in LEGACY_FAMILY_METADATA and default_break is not None:
        errors.append(f'{name}: non-legacy family must keep default_rotation_break_years=None')

    translations = entry.get('translations')
    if not isinstance(translations, dict):
        errors.append(f'{name}: translations must be an object')
        return errors

    errors.extend(_validate_translations_and_aliases(name, translations, entry, alias_owner))
    return errors


def _validate_translations_and_aliases(
    name: str,
    translations: dict[str, Any],
    entry: dict[str, Any],
    alias_owner: dict[str, str],
) -> list[str]:
    errors: list[str] = []
    for code, label in translations.items():
        if code not in SUPPORTED_LANGUAGES:
            errors.append(f'{name}: unsupported language code {code!r}')
        if not isinstance(label, str) or not label.strip() or label != label.strip():
            errors.append(f'{name}: invalid translation {code!r}: {label!r}')

    aliases = entry.get('aliases', [])
    for spelling in (name, *translations.values(), *aliases):
        key = _normalize_label(spelling)
        existing = alias_owner.get(key)
        if existing is not None and existing != name:
            errors.append(
                f'Ambiguous label/alias {spelling!r} shared by {existing!r} and {name!r}'
            )
        alias_owner[key] = name
    return errors


def _validate_legacy_preservation(
    families_by_name: dict[str, dict[str, Any]],
) -> list[str]:
    errors: list[str] = []
    missing_legacy = set(LEGACY_FAMILY_METADATA) - set(families_by_name)
    if missing_legacy:
        errors.append(f'Missing legacy families: {sorted(missing_legacy)}')

    for legacy_name, legacy_meta in LEGACY_FAMILY_METADATA.items():
        entry = families_by_name.get(legacy_name)
        if entry is None:
            continue
        if entry['default_rotation_break_years'] != legacy_meta['default_rotation_break_years']:
            errors.append(f'{legacy_name}: default_rotation_break_years changed')
        for code, expected_label in legacy_meta['translations'].items():
            actual = entry['translations'].get(code)
            if actual != expected_label:
                errors.append(
                    f'{legacy_name}: translation {code!r} expected {expected_label!r}, '
                    f'got {actual!r}'
                )
    return errors


def validate_catalogue_payload(payload: dict[str, Any]) -> list[str]:
    """Validate structure, uniqueness, legacy preservation, and alias integrity."""
    source = payload.get('source')
    families = payload.get('families')
    if not isinstance(source, dict) or not isinstance(families, list):
        return ['Catalogue must contain "source" object and "families" list.']

    errors: list[str] = []
    expected_total = source.get('total_families')
    if expected_total != len(families):
        errors.append(
            f'source.total_families ({expected_total}) != len(families) ({len(families)})'
        )

    names = [entry.get('botanical_name', '') for entry in families]
    if names != sorted(names):
        errors.append('families must be sorted alphabetically by botanical_name.')

    seen_names: set[str] = set()
    seen_wfo_ids: set[str] = set()
    phylum_counts: Counter[str] = Counter()
    alias_owner: dict[str, str] = {}
    for entry in families:
        errors.extend(
            _validate_family_entry(entry, seen_names, seen_wfo_ids, phylum_counts, alias_owner)
        )

    if dict(sorted(phylum_counts.items())) != source.get('counts_by_phylum'):
        errors.append('source.counts_by_phylum does not match family phylum counts.')

    families_by_name = {
        entry['botanical_name']: entry for entry in families if 'botanical_name' in entry
    }
    errors.extend(_validate_legacy_preservation(families_by_name))

    required_families = (
        'Aizoaceae',
        'Portulacaceae',
        'Rosaceae',
        'Polypodiaceae',
        'Pinaceae',
        'Lycopodiaceae',
    )
    for required_family in required_families:
        if required_family not in seen_names:
            errors.append(f'Required vascular family missing: {required_family}')

    return errors


def _verify_archive_md5(archive_path: Path, skip_md5: bool) -> bool:
    if skip_md5:
        return True
    actual_md5 = compute_md5(archive_path)
    if actual_md5 != PINNED_SOURCE['archive_md5']:
        print(
            f"MD5 mismatch for {archive_path}: got {actual_md5}, "
            f"expected {PINNED_SOURCE['archive_md5']}",
            file=sys.stderr,
        )
        return False
    return True


def _run_extract(archive_path: Path, output_path: Path, skip_md5: bool) -> int:
    if not _verify_archive_md5(archive_path, skip_md5):
        return 1
    payload = build_catalogue_payload(extract_wfo_vascular_families(archive_path))
    errors = validate_catalogue_payload(payload)
    if errors:
        for error in errors:
            print(f'ERROR: {error}', file=sys.stderr)
        return 1
    output_path.parent.mkdir(parents=True, exist_ok=True)
    rendered = json.dumps(payload, ensure_ascii=False, indent=2) + '\n'
    output_path.write_text(rendered, encoding='utf-8')
    print(
        f"Wrote {payload['source']['total_families']} vascular plant families "
        f"({payload['source']['version']}) to {output_path}"
    )
    return 0


def _run_validate(output_path: Path) -> int:
    payload = json.loads(output_path.read_text(encoding='utf-8'))
    errors = validate_catalogue_payload(payload)
    if errors:
        for error in errors:
            print(f'ERROR: {error}', file=sys.stderr)
        return 1
    total = payload['source']['total_families']
    print(f'Validated {total} vascular plant families from {output_path}')
    return 0


def _run_compare(archive_path: Path, output_path: Path, skip_md5: bool) -> int:
    if not _verify_archive_md5(archive_path, skip_md5):
        return 1
    wfo_families = extract_wfo_vascular_families(archive_path)
    committed = json.loads(output_path.read_text(encoding='utf-8'))
    committed_pairs = {
        (entry['botanical_name'], entry['wfo_id'], entry['phylum'])
        for entry in committed['families']
    }
    source_pairs = {
        (entry['botanical_name'], entry['wfo_id'], entry['phylum']) for entry in wfo_families
    }
    missing = sorted(source_pairs - committed_pairs)
    extra = sorted(committed_pairs - source_pairs)
    if missing or extra:
        if missing:
            print(f'Missing from catalogue ({len(missing)}): {missing[:10]}', file=sys.stderr)
        if extra:
            print(f'Extra in catalogue ({len(extra)}): {extra[:10]}', file=sys.stderr)
        return 1
    print(f'Exact match with pinned WFO source ({len(source_pairs)} accepted vascular families).')
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        '--output',
        type=Path,
        default=DEFAULT_OUTPUT_PATH,
        help='Path to the structured JSON catalogue.',
    )
    parser.add_argument(
        '--extract',
        type=Path,
        help='Extract accepted vascular families from a pinned WFO ColDP zip archive.',
    )
    parser.add_argument(
        '--compare',
        type=Path,
        help='Compare the committed JSON catalogue against a pinned WFO ColDP zip archive.',
    )
    parser.add_argument(
        '--validate',
        action='store_true',
        help='Validate the committed JSON catalogue without external files.',
    )
    parser.add_argument(
        '--skip-md5',
        action='store_true',
        help='Skip MD5 verification against PINNED_SOURCE when inspecting another archive.',
    )
    args = parser.parse_args(argv)

    if not (args.extract or args.compare or args.validate):
        parser.error('Specify at least one of --extract, --compare, or --validate.')

    if args.extract and _run_extract(args.extract, args.output, args.skip_md5) != 0:
        return 1
    if (args.validate or args.compare) and _run_validate(args.output) != 0:
        return 1
    if args.compare and _run_compare(args.compare, args.output, args.skip_md5) != 0:
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
