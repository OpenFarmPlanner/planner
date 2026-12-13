# Antigravity review request (template)

Antigravity reviews are optional (owner decision 2026-12-13): the coordinator
does not post this request or wait for it. The owner can fill in the
placeholders, run the prompt in Antigravity and post the result; a result for
the exact head still counts. The rules this template serves are in
[the review fallback order](../work-execution-queue.md#review-fallback-order)
and, for the security part,
[owner-reported Antigravity security review](../security-automation.md#owner-reported-antigravity-security-review).

Placeholders: `{{PR}}`, `{{HEAD}}` and `{{BASE}}` (full 40-character SHAs),
`{{BASE_REF}}`, `{{IMPLEMENTER}}` (Claude, Codex/GPT or Gemini), `{{FILE_COUNT}}`
and `{{SCOPE_LIST}}`: one line `- \`path\`` per changed path, each exactly once,
renamed files under both names (the scope the security gate checks). Inside the
prompt's quote, prefix each of those lines with `> `. Keep the
security part only while the PR's `security-review-completion` gate is open;
otherwise delete it from the prompt.

Never put the security marker or a result line into the request itself: a
request is not a review, and the gate reads only a report whose first line is
the marker.

---

### Antigravity review request

**PR:** #{{PR}} · **Head:** `{{HEAD}}` · **Base:** `{{BASE}}` (`{{BASE_REF}}`) · **Implemented by:** {{IMPLEMENTER}} · **Changed files:** {{FILE_COUNT}}

**Prepare on your computer:**

```bash
git fetch origin pull/{{PR}}/head
git checkout --detach {{HEAD}}
git diff {{BASE}}...{{HEAD}} --stat
```

Start a **new Antigravity conversation**. If available, choose a model from a
different family than the implementer ({{IMPLEMENTER}}).

**Prompt (paste unchanged):**

> Review pull request #{{PR}} of OpenFarmPlanner/planner, checked out at commit {{HEAD}}, against base {{BASE}}. Read CLAUDE.md and AGENTS.md first. Review only `git diff {{BASE}}...{{HEAD}}`, independently, without trusting the PR description. Do not modify, create or delete any file and do not run PR code that writes outside the checkout.
>
> Changed files (the complete scope):
>
> {{SCOPE_LIST}}
>
> Part 1, code review: correctness bugs, regressions, missing or weak tests, data-loss or migration risks, and violations of CLAUDE.md (i18n in all seven locales, docs, manual and release-note rules). Report each finding as `path:line` with severity (P0–P3), the failure scenario and a suggested fix. End part 1 with exactly one line: `Antigravity review of {{HEAD}}: No issues` or `Antigravity review of {{HEAD}}: N findings`.
>
> Part 2, security review: authentication and authorization, tenancy and project scoping, injection, unsafe deserialization, secrets, personal data in logs, emails or responses, CSRF/CORS, workflow and token permissions, and dependency risks in the changed files. Then output a separate block, ready to post as its own PR comment, in exactly this form and with nothing after its last line:
>
> ```
> <!-- antigravity-security-review:{{HEAD}} -->
> ### Antigravity security review
> Reviewed base: {{BASE}}
> Model: <the exact model name you are running as>
> Changed files:
> {{SCOPE_LIST}}
>
> <findings with path:line, severity and failure scenario, or "Findings: none" with a short summary of what was checked>
>
> Antigravity security review of {{HEAD}}: No issues
> ```
>
> Use `Antigravity security review of {{HEAD}}: N findings` as the last line when there are findings. List every changed path exactly once, nothing else, in the `Changed files` list.

**Post the results** as two separate comments on this PR: part 1 as written,
and the part 2 block unchanged, with the marker line as the comment's first
line. Do not edit either comment after posting: an edited security report is
rejected; post a new one instead. A new push needs a new review.
