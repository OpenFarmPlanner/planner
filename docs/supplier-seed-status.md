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

The nested crop API (`supplier_data` on reads, `supplier_data_input` or its alias
`supplier_data` on writes, see [API](api.md#read-and-write-names-on-crops))
and `/crop-supplier-data/` expose both values. API clients exporting supplier
rows must retain them per row and use the existing write contract to restore
them in the intended project. Recheck exemption applicability after transfer.

Portable crop exports (#2000) carry every offer with its statuses, product
and links, germination rate, notes, currency and package prices, plus the
saved seed-demand selection, in ODS, XLSX, CSV (.zip) and JSON. Spreadsheets
call these records **Supplier data** and link them by readable crop, variety
and supplier (#2135). Import merges them into the target project without
clearing stored values; target-only offers and packages stay. Exemption notes are statements about one farm, use
and period, so the import preview asks to recheck them after a transfer. The
format, merge rules and limits are in
[crop spreadsheet import](crop-spreadsheet-import.md#supplier-data-2000-2135).

Files from before #2000 stay importable. Their supplier field
(`supplierName` in JSON, **Supplier** in sheets) and the JSON array of offer
names (`supplier_names`, the **Associated seed suppliers** column) add missing
name-only associations with unknown statuses, keep existing offers and never
change the selection; a supplier name other than the current selection only
updates the retired legacy reference through the normal confirmation.

Supplier deletion/undo explicitly carries both statuses, and legacy undo
payloads without them restore `unknown`. Project history snapshots include
the fields through the existing model-field serializer.

## Package pricing

The offer editor stores an optional whole-package amount on each size. An
offer uses one currency across its packages. Project Settings supplies the
default for new offers, with an automatic EUR default for Germany and Austria
or CHF for Switzerland. The editor shows the currency and lets users choose
another one for the offer. Stored amounts retain their explicit currency when
the project default changes. Previous offer-level amounts (`price`) are no longer
shown or exported; the stored value stays unchanged.

In the API, `package_currency` is the offer's currency code and each
`packaging_sizes` entry can include a decimal `price` for that package. Zero
is an amount. Use null to clear a price. An update omitting a price keeps it
for the same size and unit. Duplicate priced sizes are rejected and removing
a size also removes its price. Supplier undo and project history carry the
currency and the package amounts.

## Independent editing (#898)

Crop details expose a compact Supplier data section next to seed requirements,
matching the Varieties section, with an **Assign supplier** button and
offer-level Edit/Delete actions. Each editor opens only the selected offer (or
a new offer). It reuses the existing supplier/package controls, inline supplier
creation, validation, keyboard save shortcut and draft/discard handling. Seed
demand opens the same editor (`CropSupplierOfferEditor`) as a dialog over its
page; see [seed-demand-calculation.md](./seed-demand-calculation.md). Saving sends only
`supplier_data_input` through PATCH on the crop endpoint. Crop identity, timing,
spacing and other metadata are not part of that request. Existing row IDs,
packaging values, status fields and other offer data are preserved. Removing all
rows sends an explicit empty list; the retired legacy supplier does not recreate
them. Failed saves retain the draft.

An invalid product or source link is identified by its field label in the
save error. After correcting the URL, the user can retry in the same editor.

Before saving, the UI reads the latest crop and merges the edited offer, and
any entries added in the dialog, into its supplier collection. Other offers
added since opening the dialog are kept.
If the selected offer itself changed or was removed, saving is refused and the
draft remains available. Deletion requires confirmation and removes only that
crop offer, preserving the supplier entity and normalized seed packages.

The normal crop editor omits supplier writes, so an unrelated crop edit cannot
overwrite offers saved independently. Seed Demand continues to use the
selected offer's package sizes and germination rate. Crop details list the
offer selected in Seed demand first; the retired legacy supplier does not
affect the order, and crop edits never send the selection back. The package
amounts and currency provide the inputs for future cost estimates tracked in #921.

### A supplier that already has an offer (#3340)

A crop holds one offer per supplier. What choosing a taken supplier does
depends on the entry (rules in `supplierOfferSwitch.ts`):

- A new entry holding nothing but its supplier shows the existing offer at once.
  Until something is edited, choosing another supplier leads back to a new entry
  (or to that supplier's offer), so a wrong pick never moves the opened offer.
  An announced hint below the Supplier field names the opened data.
- A new entry with input, or an existing offer whose supplier is changed, keeps
  its values and shows the duplicate error with **Edit existing data**. The
  button asks before discarding input of that entry; other entries are kept.

An offer that is already an entry of the dialog is expanded and the empty entry
removed. An offer added elsewhere is found by the read before saving; the button
then opens that read, and closing the dialog hands it to the page.

### Editor layout (#2032)

The editor is titled **Suppliers & package sizes**, with the crop and variety
beneath. Each supplier is one entry with a compact header showing the supplier
name and its number of package sizes (`SupplierOffersSection`, entry state in
`supplierOfferEntries.ts`). The requested offer or new draft starts expanded;
other entries are collapsible. **Assign another supplier** adds an entry,
expands it and collapses the others. Collapsing only hides an entry: its draft
values stay and are saved. A save blocked by a missing supplier or a missing
currency for package prices expands the affected entries and focuses the first
marked field; a save the server rejects expands the entries that hold the
rejected fields (all entries when that is unknown).

Inside an entry, supplier and article name pair up, the product link takes the
full width, then follow the package sizes: one compact row per size with
quantity, unit (g or seeds), optional price and its own remove button, the
offer currency beside the heading and on each price, and **Add package size**
beneath the rows. Seed status, seed exemption (with its help) and germination
rate form one group, source link and notes the last one. Fields stack on
phones and pair up from an entry width of 34rem (a container query), so the
full-screen phone dialog and the desktop dialog both use their width.

Supplier data is removed from the entry header: a saved offer has an icon
button named "Remove supplier data: <supplier>", an entry added in this
dialog can be discarded, and the requested new draft has no remove action
because Cancel leaves it. Removing an entry never deletes the project supplier
or other offers of the crop; packages are removed one by one in their rows.
