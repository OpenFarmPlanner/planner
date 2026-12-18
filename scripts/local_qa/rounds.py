"""Prepare bounded queue-maintenance tasks for the owner's interactive coding assistant."""

import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from typing import Any

from qa_pinned import is_pinned
from qa_references import references, issue_links

qa = Path(__file__).resolve().parents[2] / ".qa-review"
repo = qa.parent
PLANNER_REPO = "OpenFarmPlanner/planner"


def run(args, **kwargs):
    return subprocess.check_output(args, cwd=repo, text=True, **kwargs)


def live_queue():
    # Read the same owner-verified queue body as the worker, from trusted main.
    reader = run(["git", "show", "main:scripts/ci/agent_task_context.cjs"])
    queue = json.loads(
        run(
            [
                "node",
                "-e",
                reader + "\nconsole.log(JSON.stringify(module.exports.readTask(1058)))",
            ]
        )
    )
    if queue["state"] != "open" or queue.get("pull_request"):
        raise ValueError("Expected open execution queue #1058.")
    section = re.search(
        r"^## Ordered work items[ \t]*\r?\n(.*?)(?=^## |\Z)", queue["body"], re.M | re.S
    )
    if not section:
        raise ValueError("Cannot identify ordered work items.")
    rows = {}
    seen = set()
    for number, line in enumerate(
        (line for line in section[1].splitlines() if line.strip()), start=1
    ):
        match = re.fullmatch(
            r"\s*-\s*\[([ xX])\]\s+(PR\s+)?(?:([\w.-]+/[\w.-]+))?#([1-9]\d*)(?:\s.*)?", line
        )
        repo = (match[3] or PLANNER_REPO).lower() if match else None
        key = (repo, int(match[4])) if match else None
        if not match or key in seen:
            raise ValueError(
                "Malformed or duplicate queue entry. Inspect #1058 before continuing."
            )
        seen.add(key)
        # Rows of other repositories (for example OpenFarmPlanner/ops#78) take a
        # position in the displayed order but are not planner candidates.
        if repo == PLANNER_REPO.lower():
            rows[int(match[4])] = dict(
                row=line,
                position=number,
                checked=match[1].lower() == "x",
                pr=bool(match[2]),
            )
    return queue, rows


def label_names(number: int, labels: dict[str, Any]) -> list[str]:
    """Read an issue's complete label list from its GraphQL connection."""
    if labels["pageInfo"]["hasNextPage"]:
        raise ValueError(f"Cannot verify all labels of issue #{number}.")
    return [label["name"] for label in labels["nodes"]]


def pinned(live: dict[str, Any]) -> bool:
    """Labels are absent only for issues without live metadata in this run."""
    return is_pinned(live.get("labels", ()))


def metadata(numbers: list[int], files: bool = False) -> dict[int, dict[str, Any]]:
    """Fetch lightweight implementation evidence and label names. Codex resolves ambiguous links in the live preflight."""
    out = {}
    changed = (
        " files(first:100) { pageInfo { hasNextPage } nodes { path changeType } }"
        if files
        else ""
    )
    for start in range(0, len(numbers), 25):
        chunk = numbers[start : start + 25]
        fields = " ".join(
            f"i{n}: issue(number:{n}) {{ number state stateReason title labels(first:100) {{ pageInfo {{ hasNextPage }} nodes {{ name }} }} closedByPullRequestsReferences(first:50,includeClosedPrs:true) {{ pageInfo {{ hasNextPage }} nodes {{ number state mergeCommit {{ oid }}{changed} }} }} }}"
            for n in chunk
        )
        query = (
            'query { repository(owner:"OpenFarmPlanner",name:"planner"){'
            + fields
            + "} }"
        )
        res = json.loads(run(["gh", "api", "graphql", "-f", "query=" + query]))
        if res.get("errors"):
            raise ValueError("Incomplete GitHub response.")
        for n in chunk:
            issue = res["data"]["repository"][f"i{n}"]
            if not issue or issue["number"] != n:
                raise ValueError(f"Cannot verify queue issue #{n}.")
            issue["labels"] = label_names(n, issue["labels"])
            out[n] = issue
    return out


# Read by the running backend (settings.API_GUIDE_PATH), as in scripts/ci/classify_changes.cjs.
RUNTIME_DOCS = {"docs/api.md"}


def is_documentation(path):
    if path in RUNTIME_DOCS:
        return False
    if path.startswith("docs/"):
        return True
    return path.endswith(".md") and ("/" not in path or path.startswith(".claude/"))


def documentation_only(live):
    """Closed as completed, with only merged closing PRs that changed documentation alone."""
    linked = live.get("closedByPullRequestsReferences") or {}
    prs = linked.get("nodes") or []
    if (
        live.get("state") != "CLOSED"
        or live.get("stateReason") != "COMPLETED"
        or not prs
        or linked["pageInfo"]["hasNextPage"]
    ):
        return False
    for pr in prs:
        changed = pr.get("files")
        if (
            pr["state"] != "MERGED"
            or not pr.get("mergeCommit")
            or not changed
            or changed["pageInfo"]["hasNextPage"]
            or not changed["nodes"]
            # Renames and copies expose only their destination in this API.
            or not all(
                f.get("changeType") in {"ADDED", "MODIFIED", "DELETED"}
                and is_documentation(f["path"])
                for f in changed["nodes"]
            )
        ):
            return False
    return True


def plan(
    mode: str,
    results: dict[str, Any],
    decisions: dict[str, Any],
    queue: dict[str, Any],
    rows: dict[int, dict[str, Any]],
    info: dict[int, dict[str, Any]],
) -> dict[str, Any]:
    active = {i["number"]: i for i in results["issues"]}
    entries = []

    def entry(n: int, reason: str) -> dict[str, Any]:
        card, decision, live = (
            active.get(n, {}),
            decisions.get(str(n), {}),
            info.get(n, {}),
        )
        return dict(
            issue=n,
            title=live.get("title", card.get("title")),
            reason=reason,
            position=rows.get(n, {}).get("position"),
            pinned=pinned(live),
            reviewedPR=card.get("pr"),
            reviewedCommit=card.get("commit"),
            decisionRevision=decision.get("revision", 0),
            linkedFollowup=decision.get("followupIssue"),
            references=live.get("issueReferences", []),
        )

    if mode == "sync":
        for n, card in active.items():
            if decisions.get(str(n), {}).get("status") != "Accepted":
                continue
            if n not in rows:
                reason = "already absent — reconcile locally"
            elif rows[n]["pr"] or info[n]["state"] != "CLOSED":
                reason = "skip — no closed implementation issue"
            else:
                reason = "verify for batch removal"
            entries.append(entry(n, reason))
        for n, row in rows.items():
            if row["pr"] or row["checked"] or n in active:
                continue
            live = info.get(n, {})
            if documentation_only(live):
                item = entry(n, "verify documentation-only removal")
                item["implementation"] = [
                    dict(
                        pr=p["number"],
                        mergeCommit=p["mergeCommit"]["oid"],
                        files=[f["path"] for f in p["files"]["nodes"]],
                    )
                    for p in live["closedByPullRequestsReferences"]["nodes"]
                ]
                entries.append(item)
    else:
        for n, row in rows.items():
            if row["pr"] or row["checked"]:
                continue
            live = info[n]
            if live["state"] != "CLOSED" or live["stateReason"] == "NOT_PLANNED":
                continue
            linked = live["closedByPullRequestsReferences"]
            merged = {
                p["mergeCommit"]["oid"]
                for p in linked["nodes"]
                if p.get("mergeCommit") and p["state"] == "MERGED"
            }
            if n not in active:
                entries.append(
                    entry(
                        n,
                        "check implementation and prepare new QA"
                        if not merged
                        else "prepare new QA",
                    )
                )
            elif (
                active[n]["commit"] not in merged
                or len(merged) > 1
                or linked["pageInfo"]["hasNextPage"]
            ):
                entries.append(
                    entry(n, "recheck implementation against existing evidence")
                )
            elif (
                active[n]["queueRow"] != row["row"]
                or active[n]["position"] != row["position"]
                or active[n].get("pinned") != pinned(live)
            ):
                entries.append(entry(n, "update queue position or manual hint"))
        for n in active:
            if n not in rows or rows[n]["checked"]:
                entries.append(entry(n, "reconcile archived or checked row"))
            elif (
                rows[n]["pr"]
                or info[n]["state"] != "CLOSED"
                or info[n]["stateReason"] == "NOT_PLANNED"
            ):
                entries.append(entry(n, "reconcile reopened or ineligible issue"))
    return {
        "repository": "OpenFarmPlanner/planner",
        "queue": 1058,
        "mode": mode,
        "queueUpdatedAt": queue["updated_at"],
        "pinnedIssues": sorted(n for n, live in info.items() if pinned(live)),
        "entries": entries,
    }


def launch(mode, preview=False, agent="auto"):
    results = json.loads((qa / "results.json").read_text())
    decisions = json.loads((qa / "decisions.json").read_text())
    queue, rows = live_queue()
    accepted = {
        i["number"]
        for i in results["issues"]
        if decisions.get(str(i["number"]), {}).get("status") == "Accepted"
    }
    numbers = [
        n
        for n, row in rows.items()
        if not row["pr"] and (mode == "refresh" or n in accepted or not row["checked"])
    ]
    info = metadata(numbers, files=mode == "sync")
    job = plan(mode, results, decisions, queue, rows, info)
    if mode == "sync":
        candidates = {
            entry["issue"]: entry for entry in job["entries"] if entry["issue"] in info
        }
        for n, sources in references(sorted(candidates)).items():
            candidates[n]["references"] = issue_links(n, sources)
    print(f"OpenFarmPlanner #{job['queue']} · {mode}")
    positional = [
        i
        for i in job["entries"]
        if i["reason"] == "update queue position or manual hint"
    ]
    for i in job["entries"]:
        if i["reason"] == "update queue position or manual hint":
            continue
        print(f"  #{i['issue']}  {i['title']}  [{i['reason']}]")
        if mode == "sync":
            for link in i["references"]:
                if link["explicit"]:
                    print(f"    QA follow-up: #{link['number']} {link['title']}")
            related = [
                f"#{link['number']}" for link in i["references"] if not link["explicit"]
            ]
            if related:
                print("    Other referencing issues: " + ", ".join(related))
    if positional:
        print(
            f"  {len(positional)} existing cards have updated queue positions, manual hints or pins."
        )
    if not job["entries"]:
        print("No changes to process.")
        return
    if preview:
        print("Preview only. No review state or GitHub changes.")
        return
    if mode == "sync" and (not sys.stdin.isatty() or not sys.stdout.isatty()):
        raise ValueError(
            "Use an interactive terminal for the assistant session, or pass --preview."
        )
    folder = qa / "runs"
    folder.mkdir(mode=0o700, exist_ok=True)
    task = (qa / "test-data" / f"round-{mode}.txt").read_text()
    # Lock only the choice and handoff. The descriptor closes when the CLI starts.
    with (folder / "launcher.lock").open("a") as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        state = folder / "last-agent"
        previous = state.read_text().strip() if state.exists() else ""
        chosen = (
            ("claude" if previous == "codex" else "codex") if agent == "auto" else agent
        )
        binary = shutil.which(chosen)
        if not binary:
            raise ValueError(
                f"{chosen} CLI unavailable. Select the other assistant with --agent."
            )
        with tempfile.NamedTemporaryFile(
            "w", prefix=mode + "-", suffix=".json", dir=folder, delete=False
        ) as f:
            json.dump({**job, "agent": chosen}, f, ensure_ascii=False, indent=2)
            manifest = Path(f.name).relative_to(repo)
        prompt = f"Perform the owner's local OpenFarmPlanner QA {mode} workflow. Read {repo/manifest} for the frozen candidate list. Repository root: {repo}.\n\n{task}"
        args = [binary]
        if mode == "refresh":
            prompt += "\nRun unattended. Complete the authorized checks and local dashboard update. Record any blocked check with its reason, then continue independently with the remaining checks. The launcher has already updated the QA release. Read the repository from its root, write QA output under the review workspace, and keep GitHub read-only."
            if chosen == "codex":
                args.extend(
                    [
                        "-a",
                        "never",
                        "exec",
                        "--sandbox",
                        "workspace-write",
                        "-c",
                        "sandbox_workspace_write.network_access=true",
                        "--cd",
                        str(qa),
                        "--model",
                        "gpt-5.6-sol",
                    ]
                )
            else:
                args.extend(["--print", "--permission-mode", "auto", "--no-chrome"])
        elif chosen == "codex":
            args.extend(
                [
                    "-a",
                    "never",
                    "--sandbox",
                    "workspace-write",
                    "-c",
                    "sandbox_workspace_write.network_access=true",
                    "--cd",
                    str(repo),
                    "--model",
                    "gpt-5.6-sol",
                ]
            )
        else:
            args.append("--no-chrome")
        args.append(prompt)
        state.write_text(chosen + "\n")
        try:
            if mode == "sync":
                os.chdir(repo)
                print(f"Opening {chosen} in this terminal.", flush=True)
                os.execv(binary, args)
                return
            print(f"Refreshing the local dashboard with {chosen}.", flush=True)
            process = subprocess.Popen(args, cwd=qa, stdin=subprocess.DEVNULL)
        except OSError:
            state.write_text(previous)
            raise
    # Release the agent-selection lock before waiting for the unattended run.
    code = process.wait()
    if code:
        raise subprocess.CalledProcessError(code, args)
