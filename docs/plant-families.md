# Vascular Plant Families

OpenFarmPlanner stores `crop_family` (on `Crop` and `PublicCrop`) and
`companion_family` (on `CropCompanion`) as foreign keys to the global
`crops.PlantFamily` catalogue, keyed by each family's accepted botanical name
(e.g. `"Brassicaceae"`, `"Aizoaceae"`, `"Polypodiaceae"`).

The catalogue was expanded in #2359 from the initial 16-family shortlist to all
accepted vascular plant families from a pinned World Flora Online (WFO)
taxonomic backbone release, with zero runtime external lookups.

## Pinned Source and Licence

- **Dataset:** World Flora Online Plant List June 2026 (`2026-06`)
- **Publication date:** `2026-06-21`
- **Version DOI:** `10.5281/zenodo.20782718` (<https://zenodo.org/records/20782718>)
- **Concept DOI (all versions):** `10.5281/zenodo.7460141`
- **Source archive:** `wfo_plantlist_2026-06.zip` (ColDP format)
- **Archive MD5:** `02f989b01b8eb142ec5934bd634b3876`
- **Licence:** CC0 1.0 Universal (`CC0-1.0`)

## Filtering Rules and Resulting Count

Extraction reads the ColDP tables `taxon.tsv` and `name.tsv` directly from the
pinned archive (`scripts/extract_wfo_plant_families.py`):

1. **Accepted taxa only:** only rows present in `taxon.tsv` are considered;
   `synonym.tsv` (including historical alternative names such as `Cruciferae`,
   `Umbelliferae`, `Leguminosae`, `Compositae`, `Alliaceae`, and
   `Valerianaceae`) is excluded so no duplicate synonym families enter the
   catalogue.
2. **Family rank:** keep accepted taxa whose `name.tsv` `rank` is `family`.
3. **Vascular plants only (`Pteridobiotina`):** walk each family's parent
   chain in `taxon.tsv` across all intermediate ranks (`suborder`, `order`,
   `superorder`, `subclass`, `class`, `phylum`, `subkingdom`) and keep only
   families under `subkingdom == "Pteridobiotina"`. Non-vascular plant families
   under `subkingdom == "Bryobiotina"` (242 families: 149 `Bryophyta`, 88
   `Marchantiophyta`, 5 `Anthocerotophyta`) are excluded.

This yields **496 accepted vascular plant families** (0 duplicates, 0
provisional/unplaced families, all matching `^[A-Z][a-z]+aceae$`):

| WFO Phylum | Taxonomic group | Accepted families |
|---|---|---:|
| `Angiosperms` | Flowering plants | 430 |
| `Polypodiophyta` | Ferns and horsetails | 50 |
| `Pinophyta` | Conifers and gnetophytes | 10 |
| `Lycopodiophyta` | Lycophytes (clubmosses, quillworts, spikemosses) | 3 |
| `Cycadophyta` | Cycads | 2 |
| `Ginkgophyta` | Ginkgo | 1 |
| **Total** | **All vascular plants (`Pteridobiotina`)** | **496** |

APG IV's 416 angiosperm families is not a fixed total: WFO's Taxonomic Expert
Networks actively curate family circumscriptions (for example, WFO `2026-06`
accepts `Aizoaceae` and `Portulacaceae` independently, uses `Viburnaceae` over
`Adoxaceae`, and accepts `Chenopodiaceae` alongside `Amaranthaceae`). Existing
OpenFarmPlanner crops already assigned to `Amaranthaceae` remain unchanged — no
records are silently reclassified.

## Reproducible Data and Validation

- **Committed structured snapshot:** `backend/crops/data/vascular_plant_families.json`
- **Extractor and validator:** `scripts/extract_wfo_plant_families.py`

```bash
# Validate the committed JSON catalogue offline (no archive needed):
python3 scripts/extract_wfo_plant_families.py --validate

# Re-extract from a local copy of the pinned WFO archive:
python3 scripts/extract_wfo_plant_families.py --extract /path/to/wfo_plantlist_2026-06.zip

# Compare the committed JSON against the pinned WFO archive:
python3 scripts/extract_wfo_plant_families.py --compare /path/to/wfo_plantlist_2026-06.zip
```

## Multilingual Labels and Fallback

- All 16 original curated families preserve their approved German and English
  labels and include the reviewed French, Spanish, Italian, Portuguese, and
  Dutch labels researched in `OpenFarmPlanner/crop-data`
  (`data/plant-family-names.csv`). Portuguese `Montiaceae` intentionally omits
  a vernacular label so the scientific name `Montiaceae` is shown.
- Relevant horticultural, orchard, herb, gymnosperm, fern, and lycophyte
  families (including `Aizoaceae`, `Portulacaceae`, `Rosaceae`, `Asparagaceae`,
  `Ericaceae`, `Vitaceae`, `Grossulariaceae`, `Polypodiaceae`, `Pteridaceae`,
  `Dryopteridaceae`, `Equisetaceae`, `Pinaceae`, and `Lycopodiaceae`) carry
  attested factual botanical vernacular labels.
- When a family has no attested label in the active UI language, both
  `PlantFamily.localized_name()` and the frontend `getPlantFamilyName()` fall
  back directly to the scientific `botanical_name` — never to English or
  another locale.

## Rotation Defaults and Idempotent Population

- Existing `default_rotation_break_years` values on the original 16 families
  stay untouched (`Brassicaceae` 4; `Solanaceae`, `Apiaceae`, `Amaryllidaceae`,
  `Fabaceae`, `Amaranthaceae` 3; `Cucurbitaceae`, `Asteraceae` 2; the remaining
  8 are `NULL`).
- All 480 newly added vascular families keep `default_rotation_break_years = NULL`
  (unknown) unless agronomically justified. Unknown defaults are never
  presented as `0` years: crop rotation checks treat `NULL` as "no break
  defined" (`no_break`) when bed history exists, while explicit crop-level
  overrides (including `0`) continue to take precedence.
- **Population & upgrades:** migration
  `crops.0023_expand_vascular_plant_families` and the idempotent management
  command `python manage.py sync_plant_families` (supports `--dry-run`) both
  call `crops.plant_families.sync_vascular_plant_families()`. Re-running creates
  only missing families and missing translations and never overwrites existing
  family defaults, custom translations, or admin-added families.
- **Rollback safety:** reversing `crops.0023_expand_vascular_plant_families`
  deletes only newly added families that are not referenced by any `Crop`,
  `PublicCrop`, or `CropCompanion` row, leaving the original 16 families and
  every referenced family intact.
