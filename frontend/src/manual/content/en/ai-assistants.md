With an AI assistant such as Claude or ChatGPT, you work with your project in plain language: you ask about crops and planting plans, let it suggest beds or have it create planned planting plans. The assistant connects through the Model Context Protocol (MCP), an open standard for such connections. OpenFarmPlanner does not run an AI model of its own; the model belongs to the assistant you connect.

## What an assistant can do

- **Read:** retrieve and search the crops, crop library, locations, fields, beds, seasons, planting plans, tasks, suppliers and seed of your project.
- **Check:** suggest suitable beds with free area and check crop rotation and timing windows.
- **Change:** depending on the permissions, create and edit crops, take over crop library entries, and create and change planned planting plans.

A connection always applies to exactly one project. Members, invitations, account settings and project administration stay closed to assistants.

## Connect

The server address is under **Account settings → API access** next to **MCP server URL**, for example `https://openfarmplanner.org/api/mcp`.

1. Add a custom connector with this address in your assistant. In Claude Code, this command is enough:

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. The assistant opens the OpenFarmPlanner sign-in. Sign in if you are not signed in yet.
3. Choose the **Project** and the **Permissions**. **Read** is preselected.
4. Confirm with **Allow access**. **Deny** cancels; no data is transferred then.

Programs without this sign-in can use an API token instead, which you create on the same page.

## Permissions

| Permission | What the assistant may do |
| --- | --- |
| **Read** | Read the project's data and run checks. It cannot change anything. |
| **Read and write** | Additionally create and edit crops, take over crop library entries, import crops, and create and change planned planting plans. |
| **Read, write and delete** | Additionally delete and restore crops. |

Choose the smallest permission that covers your questions. For a different permission, revoke the connection and connect the assistant again.

### Planting plans

With **Read and write**, a connected assistant can create planned planting plans in existing seasons, up to 50 at a time. Before that it sees the same checks you see while planning: suitable beds with free area, crop rotation and timing windows. If a bed is too full, nothing is created; rotation or timing hints do not block. On planned planting plans it can change the bed, planting date, planned harvest dates, cultivation type, area and notes, as long as the plan has not changed since it was read; the bed area is always checked. Plans with recorded work, individual plants or a drawn area stay yours to change. An assistant does not create seasons, actual dates or history, and does not delete planting plans. Each call appears in the **Version history** as one entry with your name and the connection (for example “By Martin via Claude”), and you can undo it there in one step.

## Disconnect

Under **Account settings → API access**, **MCP connections (OAuth)** lists every connection with its project and permission. **Revoke** ends a connection immediately; the assistant can no longer access the project afterwards. If you are removed from a project, your connections to that project end automatically.

## Privacy

Data from the selected project is transferred to the connected assistant and its provider within the granted permission. The email addresses of other project members are not part of it: members appear by name only. The provider processes the data under its own privacy policy; details are in our privacy policy.

## Example questions

- “Which crops are on which beds in the 2027 season?”
- “Which beds still have room for 200 lettuce plants in May?”
- “Check the crop rotation if I put potatoes on bed 3.”
- “Is there beetroot in the crop library? Add it to my project.”
- “Create three successions of radishes two weeks apart in the 2027 season.”

## Technical details

The [technical MCP documentation](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md) describes the endpoints, sign-in and all tools.
