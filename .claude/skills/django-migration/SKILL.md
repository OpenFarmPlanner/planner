---
name: django-migration
description: Create, check and test a Django migration after a model change in backend/ (schema or data migration, renumbering against open PRs, reversibility, migration tests). Use whenever a models.py file changes or a migration is added, edited or renumbered.
---

# Django migration

Rules this procedure relies on live in `CLAUDE.md` ("Backend Rules", "Crop
Data Rules", "Testing Rules") and `docs/testing-and-ci.md`. Read the deep-dive
doc of the model's area (`docs/index.md`) before changing the model.

## 1. Before generating

- Units: physical measurements are stored in SI units; document the unit in
  the field's `help_text`.
- Crop-species names, synonyms and translations are never seeded by a data
  migration; they go through the crop-species API. Never edit or read
  `backend/crops/migrations/data/species_bootstrap_v1.json`.
- Check open PRs for migrations in the same app, so the number does not
  collide when both merge:
  `gh pr list --state open --json number,headRefName,files --jq '.[] | select(any(.files[]; .path | test("migrations/\\d{4}_"))) | "\(.number) \(.headRefName)"'`

## 2. Generate

```bash
cd backend
pdm run makemigrations <app>   # farm, crops, accounts, …
pdm run python manage.py makemigrations --check --dry-run   # must print "No changes detected"
pdm run migrate
```

Configure the intended database and required Django settings explicitly; a fresh
worktree does not inherit an ignored `backend/.env`. Use authorized environment
configuration for real migrations and disposable test settings per
`docs/testing-and-ci.md` for synthetic verification. Do not assume a sibling
checkout or its credentials are present in Cloud.

Give a generated migration a descriptive name (`--name add_crop_tags`) instead
of `auto_<timestamp>`. One model change, one migration; do not squash or edit
migrations that are already on `main`.

## 3. Hand-written migrations (`RunPython` / `RunSQL`)

- Provide a reverse operation (`reverse_code`), or `RunPython.noop` when
  reversing is genuinely a no-op; never leave a migration irreversible
  without saying why in the PR.
- Use `apps.get_model(...)`, never import application models or services.
- Process large tables in batches (`.iterator()`, `bulk_update`).
- Never follow a data step (`RunPython`, or `RunSQL` that writes rows) in the
  same migration with `AddIndex`, `AddConstraint`, `AlterField`, `AddField`,
  `RemoveField` or other DDL on a table the step may have written. PostgreSQL
  defers foreign-key checks to the end of the transaction, so after the data
  step they are still pending and `CREATE INDEX`/`ALTER TABLE` fails with
  "cannot ... because it has pending trigger events". SQLite does not defer,
  so tests only catch it when the step really updates rows; it broke the
  v1.362.0 deploy (`farm.0201`, #2726). Either split the DDL into a separate
  migration, or add a PostgreSQL-only `SET CONSTRAINTS ALL IMMEDIATE` step
  between them (see `fire_deferred_constraint_checks` in
  `farm/migrations/0201_*.py`). `scripts/ci/check_migration_data_then_ddl.py`
  checks this for new or changed migrations in CI; a reviewed exception takes
  the comment `# migration-check: data-then-ddl reviewed (#<issue>)`.
- A hand-written migration triggers the automated Claude code review
  (`.github/workflows/claude-pr.yml`); expect it.
- Test it in its own `test_migrations_<name>.py` file next to the app's other
  migration tests: migrate back to the predecessor, build the fixture rows,
  migrate forward, assert, and migrate forward to the leaf nodes again in
  teardown (`docs/testing-and-ci.md`, "The migration tests are the expensive
  ones"). One file per migration, because the file is deleted automatically
  once the migration runs in production ("Retiring migration tests").

## 4. Verify

```bash
cd backend
pdm run test <app>/tests/test_<area>.py <app>/tests/test_migrations_<name>.py
pdm run ruff check .
```

CI runs every `test_migrations_*.py` twice: on SQLite in `backend-tests` and on
PostgreSQL in `backend-postgres-migration-tests` (`backend/conftest.py` marks
them `postgres` and `data_migration` automatically; no per-file marker). A PR
that adds or changes a migration or a migration test (or what they depend on,
for example `migration_base.py` or `conftest.py`) runs them on PostgreSQL 15; other PRs
skip them. The check to watch is `postgres-migration-tests`, which
reports on every PR and fails when the tests were relevant and did not succeed.
The nightly "Full backend matrix" workflow runs them on PostgreSQL 15 and 16 on
`main`, and the exact release commit needs a successful manual dispatch of it
before production. A migration can pass SQLite and fail only on PostgreSQL, so run
the migration test there when the migration does more than add a column:

```bash
TEST_DB_ENGINE=postgres pdm run test <app>/tests/test_migrations_<name>.py -n0 --no-cov --create-db
```

Details and the relevance rule:
[`docs/testing-and-ci.md`](../../../docs/testing-and-ci.md#backend-checks-that-run-only-when-relevant-2768).

If the model change touches a serializer with relational fields, extend
`farm/tests/test_api_query_counts.py` (see "Testing Rules").

## 5. Ship

- The migration goes in the same commit as the model change.
- Update `docs/data-model.md` (and the area doc) when the data model changes.
- In the PR description, say whether the migration is schema-only or touches
  data, and whether it is safe to roll back (`ops/deploy/rollback.sh` restores
  the pre-deploy dump only when told to).
