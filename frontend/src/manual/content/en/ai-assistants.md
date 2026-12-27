With an AI assistant such as Claude or ChatGPT, you work with your project in plain language: you ask about crops and planting plans, let it suggest beds or have it create planned planting plans. The assistant connects through the Model Context Protocol (MCP), an open standard for such connections. OpenFarmPlanner does not run an AI model of its own; the model belongs to the assistant you connect.

## What an assistant can do

- **Read:** retrieve and search the crops, crop library, locations, fields, beds, seasons, planting plans, tasks, suppliers and seed of your project.
- **Check:** suggest suitable beds with free area and check crop rotation and timing windows.
- **Change:** depending on the permissions, create and edit crops, take over crop library entries, and create and change planned planting plans.

A connection applies to the projects you select, each with its own permission. With several connected projects, the assistant names the project in every request; it can look up which ones are connected. It can read the project settings (region, currency, default bed size, season pattern and succession rules) but not change them. Members, invitations, account settings and project administration stay closed to assistants.

## Connect

The server address is under **Account settings → API access** next to **MCP server URL**, for example `https://openfarmplanner.org/api/mcp`.

1. Add a custom connector with this address in your assistant. In Claude Code, this command is enough:

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. The assistant opens the OpenFarmPlanner sign-in. Sign in if you are not signed in yet.
3. Under **Select projects**, choose the projects and the **Permissions** for each one. **Read** is preselected; if you have only one project, it is already selected. With **Automatically add new projects I create**, projects you create later are added with **Read**; projects you are invited to are not.
4. Confirm with **Allow access**. **Deny** cancels; no data is transferred then.

Programs without this sign-in can use an API token instead, which you create on the same page.

## Permissions

| Permission | What the assistant may do |
| --- | --- |
| **Read** | Read the project's data and run checks. It cannot change anything. |
| **Read and write** | Additionally create and edit crops, take over crop library entries, import crops, and create and change planned planting plans. |
| **Read, write and delete** | Additionally delete and restore crops. |

Choose the smallest permission that covers your questions. You can change projects and permissions later without connecting the assistant again (see below).

### Planting plans

With **Read and write**, a connected assistant can create planned planting plans in existing seasons, up to 50 at a time. Before that it sees the same checks you see while planning: suitable beds with free area, crop rotation and timing windows. If a bed is too full, nothing is created; rotation or timing hints do not block. On planned planting plans it can change the bed, planting date, planned harvest dates, cultivation type, growing method, area and notes, as long as the plan has not changed since it was read; the bed area is always checked. Plans with recorded work, individual plants or a drawn area stay yours to change. An assistant does not create seasons, actual dates or history, and does not delete planting plans. Each call appears in the **Version history** as one entry with your name and the connection (for example “By Martin via Claude”), and you can undo it there in one step.

### Moderation queue

If you moderate the crop library, connecting also offers **Read moderation queue**. The switch is off and applies to the whole connection, whatever the permissions of its projects. The assistant can then list and open pending contributions for a technical review: proposed and current values, sources, possible duplicates and past decisions. It cannot approve, reject or merge anything; you decide in the app. Names and trust levels of contributors and moderators are not transferred, and neither are notes: contributors appear only as “contributor_1”, “contributor_2” and so on together with their explicit language setting (or empty if none is stored), and when a note exists, the assistant points you to the app. You switch the access on or off in **Edit connection**; it ends as soon as you no longer moderate.

With queue access on, you can also switch on **Add suggested decisions** (also in **Edit connection**; switching queue access off ends it too). The assistant may then add a suggestion to a pending contribution: approve, reject or unclear, with a short reason and optionally sources, a decision per field group and a draft of the feedback. When an approval suggestion leaves out at least one field group, the app labels it **AI suggestion: approve in part**; in bulk approval, current partial approvals, rejections and unclear suggestions start unchecked. A new suggestion replaces the earlier one. The suggestion changes nothing in the contribution and sends no notification; the contributor never sees it. Only you can approve or reject in the app. When you apply a suggestion to reject with **Use AI suggestion**, all individually rejectable field groups switch to **Don't apply** and **Reject** becomes the prominent button; changing a field group back to **Apply** restores the normal emphasis. If you then decide against an applied suggestion while the draft feedback is unchanged, the app asks first (**Edit note** or **Send anyway**). If the suggestion was updated while the dialog was open, the first click shows the new version with a notice, and the second click fills the form. After a single full or partial approval in the browser (not bulk approvals, confirmed change packages, version restores, or crop species corrections), you can undo the decision for 12 seconds with **Undo**; the notification is held until then, and an undone approval is excluded from the suggestion statistics.

### Prepare changes to the crop library (API token)

If you moderate the crop library, you can switch on **Prepare changes to the crop library** when you create an API token with **Read and write** or more. Such a token needs an expiry date at most 365 days ahead (90 days are preselected); it works until the end of that day, and an in-app notification reminds you seven days before it expires. A tool can then edit library entries, correct an entry's crop species and read its **Versions**. Nothing goes live: all changes of one token are collected as a package at the top of **Crop library contributions**, and the answers to the tool say that the change is waiting for confirmation. Any moderator, you included, opens the package with **Review all**, sees old and new values with their sources, can deselect single changes and applies the rest with **Confirm all**. Changes with a conflict, outdated changes, protected, reviewed or curated values and open questions stay in the package with their reason, and you decide on them one by one. **Discard** withdraws the remaining changes of your own package. **Versions** shows which token a change came through, who prepared it and who confirmed it. Give the token only to tools you trust; it stops working as soon as you no longer moderate.

With such a token a tool can also create and edit **Crop species changes** as drafts, map their entries and read the preview; it does not see the names of other projects there. **Apply**, **Revert** and **Discard draft** stay in the app.

## Disconnect

Under **Account settings → API access**, **MCP connections (OAuth)** lists every connection with its projects and permissions. **Edit** opens **Edit connection**: there you change the projects, the permissions and whether new projects are added automatically; **Save** applies from the assistant's next request. If you grant more than before, you see the same data transfer notice as when connecting. **Revoke** ends a connection immediately; the assistant can no longer access any of its projects afterwards. If you are removed from a project or leave it, access to that project ends automatically; the other projects of the connection stay connected.

## Privacy

Data from the selected projects is transferred to the connected assistant and its provider within the permission granted for each. The email addresses of other project members are not part of it: members appear by name only. The provider processes the data under its own privacy policy; details are in our privacy policy.

## Example questions

- “Which crops are on which beds in the 2027 season?”
- “Which beds still have room for 200 lettuce plants in May?”
- “Check the crop rotation if I put potatoes on bed 3.”
- “Is there beetroot in the crop library? Add it to my project.”
- “Create three successions of radishes two weeks apart in the 2027 season.”

## Technical details

The [technical MCP documentation](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md) describes the endpoints, sign-in and all tools.
