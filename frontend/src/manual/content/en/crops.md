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

Planning uses a crop's good and bad neighbours to check companion planting on the same bed. A neighbour can point to a specific crop, a flagged **species group** (for example “Tomato (all crop species)” covering every tomato crop species), an entire plant family, or free text. When multiple rules match on the same bed, the more specific relation wins: specific crop over species group over plant family. During spreadsheet import, a neighbour name matching a flagged species group maps directly to that group. Flagged species groups are not offered when publishing a new library entry; moderators manage the flag (including previewing and splitting dependent relations before removing it) in crop-species moderation.

## Perennial crops

- Under **Timing**, the values for **Single-cycle crop** (including seasonal harvest windows) and **Perennial planting** appear in separate tabs; for annual and biennial crops without perennial values or a perennial default, the tabs stay hidden. Switching tabs never changes the default; only **Use as default** decides how new planting plans are planned by default, while existing planting plans keep their own planning type and saving keeps the values of both tabs. Varieties inherit their crop's default and can return to it after choosing their own. In the crop library, **Use as recommendation** sets or removes a **Recommended planning type** that serves as the starting value on import. The **Life cycle** (annual, biennial, perennial) is botanical information only.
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
- **Crop species corrections in the library**: when the moderators move entries to another crop species (for example when "Lettuce" is split into "Head lettuce" and "Romaine"), your linked crops stay unchanged, including crops you published. You get one notification per project and change your crop's crop species yourself if needed. While it differs from the entry's, **Take from library** does not take over a new name.
- **Pin**: you can pin your own values locally. Updates do not overwrite them.
- **Edit multiple crops**: in multi-selection mode under **My crops**, the checkbox in the selection bar selects or clears all visible crops; a crop without its own general entry shows whether its varieties are selected. **Take from library** opens one compact confirmation dialog for all selected crops with pending updates. Safe updates and missing values apply automatically, also when a variety so far only takes the value from its crop; values the library never had stay unchanged. Locally pinned values stay protected, and for conflicts you choose a batch strategy or decide individually. **Delete** and **Use general crop color** under **More actions** also act on the selection.
- **Share**: **Share to library** publishes your own crop or your improvements. Depending on what changes, shared content appears in the library directly or after moderation review (see [Direct publication, review and contribution levels](manual:crops#direct-publication-review-and-contribution-levels)). You get the decision as a notification, with the moderator's feedback if there is any. A moderator may also apply only some of your values; the notification then lists what was applied and what was not. Only growth duration is required for publishing (for perennial crops, the annual harvest window is enough); if it is missing, enter it directly in the publish dialog; it is also saved to your crop when you publish. If the crop species already has a similar variety name (for example “Nantaise 2” and “Nantaise 2/Milan”) or the variety carries the name of the crop species, the publishing dialog points it out: you can link to the existing entry or optionally explain why your variety is distinct. The hint blocks nothing, but moderators then always review the variety.
- **Contribute**: when a linked crop differs from its entry, **Contribute to library** lets you choose the values you want to share. All other values stay in your project only. Values a variety only takes from its crop are not shared as variety values; the library fills them in from the general entry. If you keep editing a crop while your proposal is still under review, **Update proposal** updates that single open proposal instead of filing duplicates, and unchanged values are not submitted.
- **My contributions**: via the **My contributions** button at the top of the crop library (also linked from contribution notifications and the **Proposal under review** chip), you see all your own contributions with their status, field diff, per-field decisions and moderator feedback. Pending contributions can be withdrawn with confirmation. To withdraw an entry you published yourself, open it in the crop library and choose **More actions** → **Withdraw from library**; you can republish it later from your crop. When an entry is withdrawn from the crop library, open proposals for it close automatically (your own as **Withdrawn**, other contributors’ as **Closed** with a notification). Project admins can also switch to a read-only **Contributions from this project** view; contributions members made from other projects stay private. **Back to crop library** at the top of the view takes you back.
- **Sources & protection**: Values with a source, review status or protection show a small status icon beside them (book for a provided source, verified badge for reviewed/curated, lock for protected); clicking or tapping it opens the source, status, note and optional scope. Protected values (including those a variety inherits from its general crop entry) can only be changed through a reviewed change proposal; changing a value never carries a stale source or reviewed badge over automatically. When publishing, syncing or linking with shared values, you can state where the values come from under **Cite a source (optional)** with one tap (own experience, literature / leaflet, seed supplier or other) and add a title and link if you like; **Add a source for specific values** lets you give a different source for selected values. Your source appears without a name until you set a public name; citing a source is optional, never changes whether values publish directly or go to review, and stays unreviewed until a moderator confirms it. Moderators manage status, sources and protection per field group via **Sources & protection** or directly during proposal review.
- **Approve together**: On the moderation page, moderators filter open contributions by contributor, kind, crop and submission date, select them with the checkboxes (the header checkbox selects all shown) and open a summary with **Approve selected contributions**. At most 50 are approved at once, and only contributions without an open decision, each in the state shown. Contributions with conflicts, protected values, other open proposals or no recorded base stay open for individual review. The result states for each contribution whether it was approved, skipped or failed. The list names each contribution by its crop species in your language; if the stored name differs, a small **Original:** line with name and language follows. The Crop filter groups contributions of the same species across languages.
- **AI suggestions**: When an AI assistant has added a suggestion (see [AI assistants](manual:ai-assistants#moderation-queue)), the row shows it as **AI suggestion: Approve**, **AI suggestion: Reject** or **AI suggestion: Unclear**; the **AI suggestion** filter also finds contributions with **No AI suggestion**. In the review dialog the suggestion appears next to the comparison, with reason, sources, connection and date. **Use suggestion** only fills in the decision per field group and the feedback; nothing is saved until **Approve** or **Reject**. If the contribution has changed since, it reads **Outdated, the contribution has changed since** and cannot be used. **Approve together** lists each contribution's suggestion but decides by the same rules. Above the list are the totals of the last 90 days (as suggested, changed, decided the other way), without names.
- **Undo or reopen a rejection**: If you reject a contribution by mistake during individual review, clicking **Undo** in the confirmation banner right afterwards restores the contribution (including hidden drafts for new entries) to the pending queue and prevents a misleading rejection notification. Once the banner has closed, switch the contributions list to **Rejected** and click **Reopen** to return the contribution to **Pending** without sending a new notification (any still-unread rejection notification is removed silently).
- **Messages on contributions**: If the moderators need more information before deciding, they use **Ask a question** in the review dialog; the contribution stays open and keeps its place in the list, and its row shows **Question open**. You get the question with its text as a notification and answer it under **My contributions** in the contribution with **Reply** (also after a decision, even one without feedback). The conversation shows questions, replies and the moderator feedback in time order; only you and the moderators see it. A reply changes neither the status nor the values. Messages are plain text of at most 2000 characters and cannot be edited or deleted; after five messages in a row, the moderators answer next. Withdrawn, closed or merged contributions show their conversation read-only. Moderators find contributions with a reply marked **Reply received** and in the **New replies** view, where they answer, use **Mark as done** or reopen a rejected contribution with **Reopen**. Contributions with an open question or a new reply are not approved together.
- **Crop species changes (moderation)**: under **Crop species changes** on the moderation page, moderators split a crop species, merge several into one or replace one with another. **New crop species change** creates a draft with the current and new crop species. In it you map each entry (move it, keep it under the current crop species or remove it from the library; a **Suggestion** comes from the variety, botanical name and notes) and choose **Save mapping**. The preview lists new names, the general entry a variety inherits from afterwards, the affected projects and everything to resolve first. **Apply** moves all entries in one step and notifies linked projects without changing their crops. **Revert** works as long as no affected entry has been changed since.

Only moderators can edit library entries directly. Everyone else contributes through their own crops; the **Edit** button stays disabled for them.

Every change in the library is saved as a version. Under **Discussions** you can talk with others about an entry.

> The icon next to a crop shows its state: not shared yet, up to date, newer version in the library, different from the library or awaiting approval.

### Direct publication, review and contribution levels

Contributions from your own crops are routed per coherent field group. A single submission can therefore split automatically: low-risk parts appear in the library at once, while the remaining values wait together in one proposal for moderation review.

**For contributors — what publishes directly and what is reviewed first:**

- **Published directly** (in the browser at the **Standard** level):
  - genuinely missing values in low-risk field groups (such as spacing, growth and harvest duration, germination and stratification data, nutrient, light and water requirements, winter hardiness, seed type, piece or bunch weight, and thousand-kernel weight);
  - a variety value that matches the value already inherited from its general crop entry;
  - new, non-conflicting varieties and new general entries for official crop species (including a variety published together with its new general entry);
  - changes to or removals of your own values in low-risk field groups on your own published entry while nobody else relies on it (not linked from another project, no revision or approved change by anyone else, no reviewed or curated values, and for a general entry no published variety from another account).
- **Reviewed by moderation first:**
  - changes to existing values on entries used by others, as well as variety values that override a value inherited from the general entry;
  - removing values on entries used by others;
  - protected values (including inherited protected values);
  - free text, plant health (pests and diseases), good and bad neighbours, cultivation types, life cycle, and quantities outside the low-risk groups (such as yield or seed quantity);
  - proposed (not yet approved) crop species, possible duplicates or ambiguous variety names (such as a similar name or a variety carrying the name of the crop species);
  - contributions sent through an API token or a declared AI assistant. Citing a source does not change whether values publish directly or wait for review.
- **Statuses in My contributions:** **Published directly** (*Not reviewed by the moderation team*) is live in the library at once, but moderators can review, revert or remove it later. **Reverted** means a moderator undid a directly published contribution (later edits by others stay intact); you receive a notification when that happens. **Pending review** is waiting for a decision and can be withdrawn until then. **Approved**, **Partially approved** and **Rejected** show the moderation decision along with any feedback. **Withdrawn**, **Closed** and **Merged** mark proposals you withdrew, proposals closed automatically, or proposals merged into another entry. When a submission splits, both parts link to each other.

**Contribution levels:**

- **Standard**: the default for every account. The rules above apply.
- **Trusted**: granted manually by moderators only; there is no automatic promotion based on account age, activity or contribution count. Trusted accounts may additionally change unprotected values directly, add cultivation types and remove their own values on their own unused entries. Protected values, removals on used entries, name or identity changes, possible duplicates and proposed crop species still wait for review. The **Trusted** level never grants moderator rights and never enables the direct **Edit** button.
- **Restricted levels**: moderators can require prior review for every contribution of an account (**Review required**) or block crop-library contributions (**Contributions blocked**). Your own projects, imports and private crops are unaffected.

**For moderators:**

On the moderation page (**Moderate crop library**, browser session only — never through API tokens), moderators manage directly published contributions and contribution levels:

- **Published directly (recent-live feed):** lists contributions published without prior review, filterable by status, seen state, kind, crop or variety, contributor, date range and open reports. Marking rows as **Seen** only records that a moderator looked at them — it is not an approval or curation review.
- **Reverting a live contribution:** **Revert** opens a preview first. For edits, only field groups that still show the contributed value are restored to their previous value and previous source; groups changed by a later edit stay untouched and are shown as conflicts. A directly published new entry can be removed with **Remove entry** (linked project crops stay as independent crops), provided no later versions, published varieties or pending paired proposals depend on it. The contributor is notified.
- **Changing a contribution level:** via **Manage level** on a contribution or in the **Contribution levels** list under **Contribution rules** (which lists every account with a level other than **Standard**), open an account's **Contribution level** dialog. Pick the new level, enter a factual, contribution-related **Reason** (visible to moderators only, with no private details) and confirm with **Save level**; **Replace reason** updates the wording without changing the level. The change takes effect on the account's next contribution. You cannot change your own level, and changing another moderator's or admin's level requires a library admin. Superseded decisions and reasons are deleted at the latest six months after being superseded.
- **Emergency switch under Contribution rules:** the **Direct publication for standard accounts** toggle lets you pause direct publication with a reason (**Pause**). From that moment on, every contribution from standard accounts waits for review; already published entries stay live, while **Trusted** accounts and moderators continue as usual. Use **Resume** (also with a reason) to turn direct publication back on.

## Import and export crops

**Import/Export** exchanges crops as a spreadsheet. See [Import and export](manual:import-and-export) for details.
