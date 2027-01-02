Under **My crops** you maintain the crops you grow with their key properties: spacing, growing times, propagation, sowing rate and yields. Planting plans, the planting calendar, seed demand and young plant demand calculate with these data.

## Crops and varieties

1. Add a crop with the plus icon or take one from the [crop library](manual:crops#crop-library).
2. Select a crop in the list to view and edit its details.
3. Add **varieties** to a crop. Whatever you don't enter for a variety is taken from the crop. If a variety has cultivation types of its own, **Use crop value** below **Cultivation type** restores the crop's; the variety then follows later changes too.

The form shows the values that planning works with first: name, variety, cultivation type, durations, spacing, yield and seed demand. Everything else follows in sections such as **More details** or **Germination**. A section is closed while it holds no values; the colour a crop gets automatically does not count.

The crop's menu offers further actions such as versions, export or deleting.

## Seasonal time windows

The time windows for **propagation**, **direct sowing** and **transplanting** give the usual thirds of a month or calendar weeks of the year. They serve as planning hints in the planting plans.

- Time windows for the **Harvest** are in the **Single-cycle crop** tab of the form if it has the tabs **Single-cycle crop** and **Perennial planting**, and otherwise come last in the **Seasonal time windows** section.
- You can limit a time window to one cultivation environment: open field, polytunnel or greenhouse. Planting plans on fields with that environment then use these windows, otherwise the general ones.
- The **growth duration** counts the days to the harvest start: from sowing in the bed for direct sowing, from the planting date for transplanting. If a crop offers both cultivation types, the form has a field for each. Crop library entries have both values too.
- The **harvest duration** counts the days from harvest start to harvest end of one planting plan.

## Growing methods

If you grow a crop in different ways, such as onions from seed and from sets, add one method each on the crop's page in the **Growing methods** section with **Add growing method**.

- Each method has a name, a **Cultivation type** and its own durations, spacings and seasonal time windows. An empty field takes the crop's value, shown in grey in the field.
- **Edit** changes a method. The menu next to it lets you **Duplicate** it, for example as the starting point for a similar method, move it or **Delete** it. Planting plans with a deleted method then use the crop's values again.
- Varieties use the growing methods of their crop; you edit them in the crop.
- In a [planting plan](manual:planting-plans) you choose the method whose values it uses.
- The section shows each method with its values and its time windows in the year.

## Crop rotation and companion planting

Under **Crop rotation properties** you set the **crop family** and the **rotation break**. The selector covers all accepted vascular plant families: common families appear first, and you can search by local or scientific name. The rotation break is the number of years without that crop family on the same bed. Without a value of its own, the crop family's default applies; if a family has no default, the rotation break stays unspecified until you enter your own value.

Planning uses a crop's good and bad neighbours to check companion planting on the same bed. A neighbour can point to a specific crop, a flagged **species group** (for example “Tomato (all crop species)” covering every tomato crop species), an entire plant family, or free text. When multiple rules match on the same bed, the more specific relation wins: specific crop over species group over plant family. During spreadsheet import, a neighbour name matching a flagged species group maps directly to that group. Flagged species groups are not offered when publishing a new library entry. In the editor, a typed name is only matched when you leave the field, press Enter or save; below a selected species group you see which crop species it includes.

## Perennial crops

- Under **Timing**, the values for **Single-cycle crop** (including seasonal harvest windows) and **Perennial planting** appear in separate tabs; for annual and biennial crops without perennial values or a perennial default, the tabs stay hidden. Switching tabs never changes the default; only **Use as default** decides how new planting plans are planned by default, while existing planting plans keep their own planning type and saving keeps the values of both tabs. Varieties inherit their crop's default and can return to it after choosing their own. In the crop library, **Use as recommendation** sets or removes a **Recommended planning type** that serves as the starting value on import. The **Life cycle** (annual, biennial, perennial) is botanical information only.
- If a harvest window ends before it starts, it continues into the following year.
- The **first-harvest delay** counts from planting. Zero or a blank field allows harvest from the planting date.
- Plan trees and shrubs as individual plants in the [Graphic](manual:graphic).

## Task templates and recurring tasks

Tasks for propagation, sowing, planting and the start of harvest are created automatically from the planned dates of every planting plan. Do not add templates for them, or they appear twice.

Under **Task templates** on a crop, you define recurring or one-off care steps that are generated automatically as individual tasks in the **Overview** for every planting plan of that crop:

1. Choose **Add template** on the crop and enter a **Title** and optional description.
2. Under **Repeat**, choose **Once**, **Every year** (available for perennial crops or crops with perennial values) or **Every … days**.
3. Choose the **Reference event** (**Start propagation**, **Direct sowing**, **Transplant**, **Start harvesting** or **Finish harvesting**) and the **Offset in days** (negative values fall before the event, positive values after, from −3650 to 3650 days). With **Every year**, you can also pick **Date in the year** (day and month without an offset, e.g. for winter pruning).
4. With **Every … days**, enter the **Interval in days** and choose under **Repeat until** whether to generate a fixed **Number of tasks** (up to 1000 per template and planting plan) or repeat until **Start harvesting** or **Finish harvesting**.

Each occurrence is created as its own task in the season containing its due date and can be checked off or rescheduled independently. For perennial plantings, yearly templates follow each season's harvest window, the anniversary, or the chosen date in the year until the clearing date. For existing perennial plantings, yearly templates and one-time templates on the annual harvest window do not add overdue tasks for past dates when creating, editing or deleting a template or updating the plan. Deleting a template later keeps already completed tasks and manually edited dates.

## Crop library

The crop library contains community-maintained crops that every project can use.

- **Search**: the import dialog and the crop library find the same crops, also by other names, plant family or EPPO code. Accents do not matter (“rube” finds “Rübe”). **Open crop library** takes the search text with it. When a crop matches only through another name, its row shows it (“Synonym: …”).
- **Import**: take a crop into your project as your own copy. An import with varieties is saved as a whole: if anything fails, nothing is imported. Varieties published later are not added automatically.
- **Take from library**: when an imported crop changes in the library, you see it on your crop and decide which values to take over.
- **Import several crops**: select several crops in the crop library and choose **Import**. The preview lists what needs a decision first (**Review**), then the ready crops and the already linked ones. Varieties are collapsed below their crop. **For all** sets the action; in each row you can choose **Link**, **Import once** or **Skip**. **Choose values** decides which values come from the library, and **Reset to preselection** undoes that.
- **Crop species corrections in the library**: when the moderators move entries to another crop species (for example when "Lettuce" is split into "Head lettuce" and "Romaine"), you decide in the review whether your linked crops follow, including crops you published; only a plain replacement switches them automatically (see below). You get one notification per project; it opens **Review crop species changes**, as does the button **Review crop species** on an affected crop. For each crop choose the suggested or another crop species, **Keep** or **Decide later**; **Apply all suggestions** sets every suggestion at once. The crop can be renamed along the way, a variety then inherits from the crop of its new crop species (taken over from the library if your project has none), and a crop takes its varieties along. If varieties under review would be left behind without their crop, the review shows which values they lose and you decide on them too. **Apply** saves a restore point first; **Undo** in the message that follows restores everything; if varieties were added or edited since whose inherited values this can change, a dialog names them for you to confirm first. While it differs from the entry's, **Take from library** does not take over a new name. When the library only replaces one crop species with another, linked crops are switched automatically if their whole group can follow without a question; their names stay. The notification says so, and an admin can undo it in the version history. With **Always confirm crop library changes first** in the project settings (**Crop planning**), this goes to the review first as well. If the moderators removed the linked entry from the library in the process, the crop shows **Entry replaced** and its hint names the crop species the entry went into; if you open the old entry in the crop library, buttons lead to the new entries. A merged or replaced crop species is no longer offered when you choose a crop species for a new crop; your crops keep it, and you can still add varieties to such a crop.
- **Pin**: you can pin your own values locally. Updates do not overwrite them.
- **Edit multiple crops**: in multi-selection mode under **My crops**, the checkbox in the selection bar selects or clears all visible crops; a crop without its own general entry shows whether its varieties are selected. **Take from library** opens one compact confirmation dialog for all selected crops with pending updates. Safe updates and missing values apply automatically, also when a variety so far only takes the value from its crop; values the library never had stay unchanged. Locally pinned values stay protected, and for conflicts you choose a batch strategy or decide individually. Before you update, the dialog says how many crops change with your choice; the result names kept own values and each skipped crop with its reason. **Delete** and **Use general crop color** under **More actions** also act on the selection.
- **Share**: **Share to library** publishes your own crop or your improvements. Depending on what changes, shared content appears in the library directly or after moderation review (see [Direct publication, review and contribution levels](manual:crops#direct-publication-review-and-contribution-levels)). You get the decision as a notification, with the moderator's feedback if there is any. A moderator may also apply only some of your values; the notification then lists what was applied and what was not. Only growth duration is required for publishing (for perennial crops, the annual harvest window is enough); if it is missing, enter it directly in the publish dialog; it is also saved to your crop when you publish. If the crop species already has a similar variety name (for example “Nantaise 2” and “Nantaise 2/Milan”) or the variety carries the name of the crop species, the publishing dialog points it out: you can link to the existing entry or optionally explain why your variety is distinct. The hint blocks nothing, but moderators then always review the variety.
- **Contribute**: when a linked crop differs from its entry, **Contribute to library** lets you choose the values you want to share. Your own differing values are preselected under **My crop** to be shared (or under **Local only** when they cannot be shared); if you choose **Library** instead, the summary shows how many of your own values will be replaced. All other values stay in your project only. Values a variety only takes from its crop are not shared as variety values; the library fills them in from the general entry. If you keep editing a crop while your proposal is still under review, **Update proposal** updates that single open proposal instead of filing duplicates, and unchanged values are not submitted. You confirm with **Contribute**, or with **Apply** when nothing is shared. In changed notes, removed words are struck through under **Library** and new ones are underlined under **My crop**; the shortened text starts at the first change. Notes in different languages and largely rewritten texts are not marked.
- **Values not accepted**: if the moderators accept only part of your contribution or reject it, the crop shows, for example, **2 values not accepted**. Click it to open the comparison: a general moderator note appears once above the list, while field-specific notes appear at their field. **Local only** is preselected and keeps your value; you can also take the library value or submit yours once more with **Propose again**, which opens **Cite a source (optional)** directly. Only you and the project admins see the feedback.
- **Notes language**: importing copies the notes in your language (otherwise English, otherwise another available language) and saves that language on the crop. Sharing edited notes updates that same language version; notes you wrote yourself are saved in your language. When notes came from a fallback in another language and you edit and share them, the sync dialog asks whether to add them as a version in your language or improve the existing language version. When most of the loaded text is still there, improving the existing language version is preselected; otherwise adding a version in your language is preselected.
- **My contributions**: via the **My contributions** button at the top of the crop library (also linked from contribution notifications and the **Proposal under review** chip), you see all your own contributions with their status, field diff, per-field decisions and moderator feedback. Pending contributions can be withdrawn with confirmation. To withdraw an entry you published yourself, open it in the crop library and choose **More actions** → **Withdraw from library**; you can republish it later from your crop. When an entry is withdrawn from the crop library, open proposals for it close automatically (your own as **Withdrawn**, other contributors’ as **Closed** with a notification). Project admins can also switch to a read-only **Contributions from this project** view; contributions members made from other projects stay private. **Back to crop library** at the top of the view takes you back.
- **Sources & protection**: Values with a source, review status or protection show a small status icon beside them (book for a provided source, verified badge for reviewed/curated, lock for protected); clicking or tapping it opens the source, status, note and optional scope. Protected values (including those a variety inherits from its general crop entry) can only be changed through a reviewed change proposal; changing a value never carries a stale source or reviewed badge over automatically. When publishing, syncing or linking with shared values, you can state where the values come from under **Cite a source (optional)** with one tap (own experience, literature / leaflet, seed supplier or other) and add a title and link if you like; **Add a source for specific values** lets you give a different source for selected values. Your source appears without a name until you set a public name; citing a source is optional, never changes whether values publish directly or go to review, and stays unreviewed until a moderator confirms it.
- **Messages on contributions**: If the moderators need more information before deciding, they ask you a question; the contribution stays open and keeps its place in the list, and its row shows **Question open**. You get the question with its text as a notification and answer it under **My contributions** in the contribution with **Reply** (also after a decision, even one without feedback). The conversation shows questions, replies and the moderator feedback in time order; only you and the moderators see it. For a partially approved contribution, the conversation always contains the decision with the fields that were and were not applied, even without feedback. A reply changes neither the status nor the values. Messages are plain text of at most 2000 characters and cannot be edited or deleted; after five messages in a row, the moderators answer next. Withdrawn, closed or merged contributions show their conversation read-only. An unsent reply is never dropped without asking: **Cancel** below the field, **Close** and **Open in crop library** ask first, and a click beside the dialog leaves it open.

Only moderators can edit library entries directly. Everyone else contributes through their own crops; the **Edit** button stays disabled for them.

Every change in the library is saved as a version. For changed notes, a version lists each changed language separately with its old and new text. A restore by anyone other than a moderator waits for review by the moderators. Under **Discussions** you can talk with others about an entry.

> The icon next to a crop shows its state: not shared yet, up to date, newer version in the library, different from the library, values not accepted or awaiting approval.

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

**Moderation:** how to become a moderator, review contributions and give up the role is explained in [Moderating the crop library](manual:library-moderation).

## Import and export crops

**Import/Export** exchanges crops as a spreadsheet. See [Import and export](manual:import-and-export) for details.
