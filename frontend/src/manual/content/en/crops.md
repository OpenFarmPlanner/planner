Under **My crops** you maintain the crops you grow with their key properties: spacing, growing times, propagation, sowing rate and yields. Planting plans, the planting calendar, seed demand and young plant demand calculate with these data.

## Crops and varieties

1. Add a crop with the plus icon or take one from the [crop library](manual:crops#crop-library).
2. Select a crop in the list to view and edit its details.
3. Add **varieties** to a crop. Whatever you don't enter for a variety is taken from the crop.

The crop's menu offers further actions such as versions, export or deleting.

## Seasonal time windows

The time windows for **propagation**, **direct sowing** and **transplanting** give the usual thirds of a month or calendar weeks of the year. They serve as planning hints in the planting plans.

- You can limit a time window to one cultivation environment: open field, polytunnel or greenhouse. Planting plans on fields with that environment then use these windows, otherwise the general ones.
- The **harvest duration** counts the days from harvest start to harvest end of one planting plan.

## Crop rotation and companion planting

Under **Crop rotation properties** you set the **crop family** and the **rotation break**. The selector covers all accepted vascular plant families: common families appear first, and you can search by local or scientific name. The rotation break is the number of years without that crop family on the same bed. Without a value of its own, the crop family's default applies; if a family has no default, the rotation break stays unspecified until you enter your own value.

Planning uses a crop's good and bad neighbours to check companion planting on the same bed.

## Perennial crops

- The **Planning type** decides how new planting plans of a crop are planned: as a **Single-cycle crop** or as a **Perennial planting** that stays on the bed for several years. The **Life cycle** (annual, biennial, perennial) is botanical information only. If you change the planning type, existing planting plans keep their own. The crop library can give a **Recommended planning type**; it is the starting value when you import the crop.
- If a harvest window ends before it starts, it continues into the following year.
- The **first-harvest delay** counts from planting. Zero or a blank field allows harvest from the planting date.
- Plan trees and shrubs as individual plants in the [Graphic](manual:graphic).

## Task templates and recurring tasks

Under **Task templates** on a crop, you define recurring or one-off care steps that are generated automatically as individual tasks in the **Overview** for every planting plan of that crop:

1. Choose **Add template** on the crop and enter a **Title** and optional description.
2. Choose the **Reference event** (**Start propagation**, **Direct sowing**, **Transplant**, **Start harvesting** or **Finish harvesting**) and the **Offset in days** (negative values fall before the event, positive values after, from −3650 to 3650 days).
3. For repeating work—such as weekly hoeing or pruning—enable **Repeat**, enter the **Interval in days**, and choose under **Repeat until** whether to generate a fixed **Number of tasks** (up to 1000 per template and planting plan) or repeat until **Start harvesting** or **Finish harvesting**.

Each occurrence is created as its own task that can be checked off or rescheduled independently. Deleting a template later keeps already completed tasks and manually edited dates.

## Crop library

The crop library contains community-maintained crops that every project can use.

- **Import**: take a crop into your project as your own copy.
- **Take from library**: when an imported crop changes in the library, you see it on your crop and decide which values to take over.
- **Pin**: you can pin your own values locally. Updates do not overwrite them.
- **Edit multiple crops**: in multi-selection mode under **My crops**, the checkbox in the selection bar selects or clears all visible crops; a crop without its own general entry shows whether its varieties are selected. **Take from library** opens one compact confirmation dialog for all selected crops with pending updates. Safe updates and missing values apply automatically, also when a variety so far only takes the value from its crop; values the library never had stay unchanged. Locally pinned values stay protected, and for conflicts you choose a batch strategy or decide individually. **Delete** and **Use general crop color** under **More actions** also act on the selection.
- **Share**: **Share to library** publishes your own crop or your improvements. Shared entries appear in the library once a moderator has approved them. You get the decision as a notification, with the moderator's feedback if there is any. A moderator may also apply only some of your values; the notification then lists what was applied and what was not. Only growth duration is required for publishing (for perennial crops, the annual harvest window is enough); if it is missing, enter it directly in the publish dialog; it is also saved to your crop when you publish. If the crop species already has a similar variety name (for example “Nantaise 2” and “Nantaise 2/Milan”) or the variety carries the name of the crop species, the publishing dialog points it out: you can link to the existing entry or optionally explain why your variety is distinct. The hint blocks nothing, but moderators then always review the variety.
- **Contribute**: when a linked crop differs from its entry, **Contribute to library** lets you choose the values you want to share. All other values stay in your project only. Values a variety only takes from its crop are not shared as variety values; the library fills them in from the general entry. If you keep editing a crop while your proposal is still under review, **Update proposal** updates that single open proposal instead of filing duplicates, and unchanged values are not submitted.
- **My contributions**: via the **My contributions** button at the top of the crop library (also linked from contribution notifications and the **Proposal under review** chip), you see all your own contributions with their status, field diff, per-field decisions and moderator feedback. Pending contributions can be withdrawn with confirmation. When an entry is withdrawn from the crop library, open proposals for it close automatically (your own as **Withdrawn**, other contributors’ as **Closed** with a notification). Project admins can also switch to a read-only **Contributions from this project** view; contributions members made from other projects stay private. **Back to crop library** at the top of the view takes you back.
- **Sources & protection**: Reviewed and curated values display their source, curation status and optional scope inline beneath the field. Protected values (including those a variety inherits from its general crop entry) can only be changed through a reviewed change proposal; changing a value never carries a stale source or reviewed badge over automatically. When publishing, syncing or linking with shared values, you can state where the values come from under **Cite a source (optional)** with one tap (own experience, literature / leaflet, seed supplier or other) and add a title and link if you like; **Add a source for specific values** lets you give a different source for selected values. Your source appears without a name until you set a public name; citing a source is optional, never changes whether values publish directly or go to review, and stays unreviewed until a moderator confirms it. Moderators manage status, sources and protection per field group via **Sources & protection** or directly during proposal review.
- **Approve together**: On the moderation page, moderators filter open contributions by contributor, kind, crop and submission date, select them with the checkboxes (the header checkbox selects all shown) and open a summary with **Approve selected contributions**. At most 50 are approved at once, and only contributions without an open decision, each in the state shown. Contributions with conflicts, protected values, other open proposals or no recorded base stay open for individual review. The result states for each contribution whether it was approved, skipped or failed. The list names each contribution by its crop species in your language; if the stored name differs, a small **Original:** line with name and language follows. The Crop filter groups contributions of the same species across languages.
- **Undo or reopen a rejection**: If you reject a contribution by mistake during individual review, clicking **Undo** in the confirmation banner right afterwards restores the contribution (including hidden drafts for new entries) to the pending queue and prevents a misleading rejection notification. Once the banner has closed, switch the contributions list to **Rejected** and click **Reopen** to return the contribution to **Pending** without sending a new notification (any still-unread rejection notification is removed silently).
- **Messages on contributions**: If the moderators need more information before deciding, they use **Ask a question** in the review dialog; the contribution stays open and keeps its place in the list, and its row shows **Question open**. You get the question with its text as a notification and answer it under **My contributions** in the contribution with **Reply** (also after a decision, even one without feedback). The conversation shows questions, replies and the moderator feedback in time order; only you and the moderators see it. A reply changes neither the status nor the values. Messages are plain text of at most 2000 characters and cannot be edited or deleted; after five messages in a row, the moderators answer next. Withdrawn, closed or merged contributions show their conversation read-only. Moderators find contributions with a reply marked **Reply received** and in the **New replies** view, where they answer, use **Mark as done** or reopen a rejected contribution with **Reopen**. Contributions with an open question or a new reply are not approved together.

Only moderators can edit library entries directly. Everyone else contributes through their own crops; the **Edit** button stays disabled for them.

Every change in the library is saved as a version. Under **Discussions** you can talk with others about an entry.

> The icon next to a crop shows its state: not shared yet, up to date, newer version in the library, different from the library or awaiting approval.

## Import and export crops

**Import/Export** exchanges crops as a spreadsheet. See [Import and export](manual:import-and-export) for details.
