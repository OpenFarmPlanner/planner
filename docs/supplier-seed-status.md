# Supplier seed status

`CropSupplierData` records the seed status of a supplier's offer for a project
crop. `seed_status` accepts `organic`, `in_conversion`, `conventional`, or
`unknown`. `seed_exemption_status` accepts `approved`, `not_approved`,
`not_required`, or `unknown`. Both default to `unknown`; API clients can omit
them. Empty strings, null and unrecognised choices are rejected. An update
that omits either field preserves its stored value. Choosing Unknown resets it.
The dedicated supplier-data section on crop details edits these values through
an independently saved dialog; the general crop editor omits supplier fields.
There is no new seed-management module or automatic approval workflow.

## Domain limits

Seed certification describes the offer; an exemption is not an intrinsic
property of a supplier or variety. It can depend on the farm, certification
body/jurisdiction, intended use, quantity, season and validity period.
Consequently, `seed_exemption_status` is only a manually maintained note in
this project's supplier row. `approved` does not certify that the current
farm or planting plan is covered, and `not_required` is a user's statement,
not a rule inferred from `organic`. No combinations are automatically forced.
The editor asks users to check farm, use and period separately. Approval
references, documents, quantities and expiry dates are not tracked here.
A future authoritative approval workflow would need farm/use-scoped records.

The existing unique constraint allows **one row per crop and supplier**.
Two offers of the same variety from different suppliers can have independent
statuses. Multiple simultaneous offers/lots from the same supplier cannot
be represented separately; the row describes the offer currently maintained
by the project. Statuses are not inherited by varieties or published to the
shared crop library. Switching a supplier does not transfer another row's
status, and seed-demand calculations do not use these fields.

## Existing data, import/export and recovery

The additive schema migration populates existing rows with `unknown` without
changing their product, price, packaging or other seed metadata. It is reversible;
rolling it back drops the two new columns and loses their values.

The nested crop API (`supplier_data` on reads, `supplier_data_input` on writes)
and `/crop-supplier-data/` expose both values. API clients exporting supplier
rows must retain them per row and use the existing write contract to restore
them in the intended project. Recheck exemption applicability after transfer.

Portable crop exports include the selected seed-demand supplier and the
names of all supplier offers on each crop or variety. JSON stores the offer names in
`supplier_names`. CSV, XLSX and ODS place the same JSON array in the localized
**Associated seed suppliers** column. For example, `["Seeds, North","Semences; Bio"]`
identifies two suppliers even though their names contain delimiters. The
supplier field (`supplierName` in JSON, **Supplier** in sheets) names the
crop's saved Seed demand selection, its single authoritative supplier choice
(#1999). It is empty without a saved selection, also for a single offer that
Seed demand only uses automatically. Before #1999 it named the retired legacy
`Crop.supplier`, which is no longer exported.

Import resolves names within the active project, matches the crop or variety
by its existing identity, and adds missing associations. Repeated names use
the project's normal supplier-name matching. A blank, omitted or empty
association list leaves existing offers in place. The association list never
selects a supplier. Files do not carry the selection yet: import ignores a
`selected_seed_demand_supplier` key and never sets, replaces or clears a
selection, so a deliberately cleared one stays cleared. A supplier name that
equals the crop's current selection is no change. Any other supplier name,
from old and new files alike, only updates the retired legacy reference
through the normal preview and confirmation.

Portable crop files carry supplier names. Product links, package sizes and
prices, currencies, germination rates, offer notes, statuses, and the separate
seed-demand calculation selection stay in the source project; a follow-up
portable-export issue will serialize the selection and complete offers. Existing target
offers keep their metadata, and new offers use the default unknown statuses.
Use project history or the nested supplier API for workflows that need that
offer metadata.

Supplier deletion/undo explicitly carries both statuses, and legacy undo
payloads without them restore `unknown`. Project history snapshots include
the fields through the existing model-field serializer.

## Package pricing

The offer editor stores an optional whole-package amount on each size. An
offer uses one currency across its packages. Project Settings supplies the
default for new offers, with an automatic EUR default for Germany and Austria
or CHF for Switzerland. The editor shows the currency and lets users choose
another one for the offer. Stored amounts retain their explicit currency when
the project default changes. Previous offer-level amounts display as legacy
prices with unknown package and currency.

In the API, `package_currency` is the offer's currency code and each
`packaging_sizes` entry can include a decimal `price` for that package. Zero
is an amount. Use null to clear a price. An update omitting a price keeps it
for the same size and unit. Duplicate priced sizes are rejected and removing
a size also removes its price. Supplier undo and project history carry the
currency and the package amounts.

## Independent editing (#898)

Crop details expose a compact Supplier data section next to seed requirements,
matching the Varieties section, with an Add button and offer-level Edit/Delete
actions. Each editor opens only the selected offer (or a new offer). It reuses the
existing supplier/package controls, inline supplier creation, validation,
keyboard save shortcut and draft/discard handling. Saving sends only
`supplier_data_input` through PATCH on the crop endpoint. Crop identity, timing,
spacing and other metadata are not part of that request. Existing row IDs,
packaging values, status fields and other offer data are preserved. Removing all
rows sends an explicit empty list; the retired legacy supplier does not recreate
them. Failed saves retain the draft.

An invalid product or source link is identified by its field label in the
save error. After correcting the URL, the user can retry in the same editor.

Before saving, the UI reads the latest crop and merges the edited offer into
its supplier collection. Other offers added since opening the dialog are kept.
If the selected offer itself changed or was removed, saving is refused and the
draft remains available. Deletion requires confirmation and removes only that
crop offer, preserving the supplier entity and normalized seed packages.

The normal crop editor omits supplier writes, so an unrelated crop edit cannot
overwrite offers saved independently. Seed Demand continues to use the
selected offer's package sizes and germination rate. Crop details list the
offer selected in Seed demand first; the retired legacy supplier does not
affect the order, and crop edits never send the selection back. The package
amounts and currency provide the inputs for future cost estimates tracked in #921.
