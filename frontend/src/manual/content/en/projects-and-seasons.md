## Projects

A project holds all data of one farm: growing areas, crops, planting plans, harvests and suppliers. You can work in several projects.

- Use the project switcher in the top bar to open another project or create one with **New project**.
- A deleted project stays in the project switcher's **Trash** for 30 days and can be restored until then.

### Units

Under **Project settings → General → Units**, an admin chooses **Metric** (m, cm, m², kg) or **US customary** (ft, in, ft², lb). The choice applies to everyone in the project and only changes how values are shown and entered, no stored value. A project created with **New project** starts in metric, or in US customary units if your app language is **English (US)**. Import and export files stay metric. This manual uses metric units.

## Working as a team

1. Open the menu at the top right and choose **Project settings**.
2. Under **Invite someone**, enter the email address, choose the role **Member** or **Admin** and confirm with **Invite**.
3. The invited person receives an email and joins the project.

Everyone in the project has the role **Member** or **Admin**; there is always at least one admin. Changes made by others appear without reloading. Choose **Roles and permissions** under **Members** to open the comparison at any time:

- **Member:** Views, creates, edits and deletes ordinary project data (growing areas, crops, planting plans, harvests, tasks and suppliers), manages seasons and the season pattern, exports project data, views the member list and version history, and undoes their own Graphic moves.
- **Admin:** Has all Member permissions and can also edit project settings (name, regional terms, default currency, units, default bed dimensions, crop planning, crop library), invite people, revoke invitations, change other members' roles or remove them, restore earlier project versions from version history, and delete or restore the project within 30 days.

The **Admin** role applies only to that project — not to platform administration, public crop-library moderation or API tokens.

## Version history

Every change is saved and can be traced. **Open version history** in the menu at the top right (`Alt` + `V`) shows who changed what and when, and restores earlier states.

## Seasons

Planting plans always belong to a season. Regular seasons last twelve months and start on the first day of the month you set in the **season pattern**, for example on 1 January or 1 October.

- The **season selector** in the top bar shows the active season. Switch seasons or create the next one there.
- Change the season pattern in the **Project settings**. The change only applies to seasons created afterwards.
- The planting dates of a planting plan fall within its season.

### Create a new season

1. Open the season selector and choose the suggestion **Create season …**.
2. Turn on **Copy planting plans** if you want to start from the previous season's plans.
3. Confirm with **Create**.

If the pattern does not follow on seamlessly from the last season, choose whether to keep the gap or overlap, create a transition season or pick the start yourself.

If a season for this period was deleted earlier, **Create** restores it with its planting plans. The dialog names the number, and **Copy planting plans** starts turned off. If you turn it on, the copied plans come on top.

### Copy data from an earlier season

**Copy season data** in a season's menu copies planting plans from an earlier season:

1. Choose the **Source season**.
2. Optional: **Use actual dates as planned dates**. Where an actual date is missing, the previous planned date is used.
3. Check the **Preview**. It shows how many planting plans are added and which ones do not fit the target season. In the preview you can expand the planting plans that lose their graphical placement: crop, beds and, where they change, area and plant count. The preview shown when you create a season does the same. Plans whose growing area is unavailable in the target season are counted separately.
4. If there are crop rotation conflicts, choose **Copy without a bed**, **Copy onto the same beds anyway** or **Do not copy**.

Perennial planting plans continue and stay in their original season. In later seasons their planning fields remain read-only (edit them in their originating season), while notes and photos can be added and edited directly.

When **Apply parcel rotation** is enabled, parcels in a group may have different numbers of beds. Beds are mapped in their configured order; area plans from excess beds are copied without a bed (with unchanged area), while individual plantings on those beds are not copied. Graphical planting layouts move unchanged whenever all parts fit in the target bed without overlapping other plans.
