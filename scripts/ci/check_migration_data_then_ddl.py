#!/usr/bin/env python3
"""Flag migrations that write data and then change the schema (#2728).

PostgreSQL defers foreign-key checks to the end of the transaction. After a
``RunPython``/``RunSQL`` step has written rows, a later ``AddIndex``,
``AddConstraint``, ``AlterField`` or similar DDL on the same table fails with
"cannot CREATE INDEX ... because it has pending trigger events" (this broke the
v1.362.0 deploy, #2726). SQLite does not defer, so the test suite does not
catch it unless the data step actually updates rows.

A finding is cleared by either of:
- a ``SET CONSTRAINTS ALL IMMEDIATE`` step (a ``RunSQL`` or a ``RunPython``
  function containing that statement) between the data step and the DDL;
- the marker comment ``# migration-check: data-then-ddl reviewed (#<issue>)``
  anywhere in the file, for reviewed cases.

Usage:
    check_migration_data_then_ddl.py PATH [PATH ...]
    check_migration_data_then_ddl.py --base REF   # files added/changed since REF
    check_migration_data_then_ddl.py --all        # every backend migration
"""

from __future__ import annotations

import argparse
import ast
import re
import subprocess
import sys
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATION_PATH = re.compile(r"(^|/)backend/[^/]+/migrations/\d{4}_[^/]*\.py$")
ALLOW_MARKER = re.compile(r"#\s*migration-check:\s*data-then-ddl\s+reviewed")
CLEARING_STATEMENT = re.compile(r"SET\s+CONSTRAINTS\s+ALL\s+IMMEDIATE", re.IGNORECASE)

DATA_OPERATIONS = frozenset({"RunPython", "RunSQL"})
SCHEMA_OPERATIONS = frozenset({
    "AddField", "RemoveField", "AlterField", "RenameField",
    "AddIndex", "RemoveIndex", "RenameIndex",
    "AddConstraint", "RemoveConstraint",
    "AlterUniqueTogether", "AlterIndexTogether",
    "CreateModel", "DeleteModel", "RenameModel", "AlterModelTable",
})


@dataclass(frozen=True)
class Finding:
    path: str
    data_operation: str
    data_line: int
    schema_operation: str
    schema_line: int

    def render(self) -> str:
        return (
            f"{self.path}: {self.data_operation} (line {self.data_line}) is followed by "
            f"{self.schema_operation} (line {self.schema_line})"
        )


def _operation_name(call: ast.Call) -> str:
    func = call.func
    if isinstance(func, ast.Attribute):
        return func.attr
    return func.id if isinstance(func, ast.Name) else ""


def _operations(tree: ast.Module) -> list[ast.Call]:
    for node in ast.walk(tree):
        if not isinstance(node, ast.ClassDef):
            continue
        for stmt in node.body:
            value = None
            if isinstance(stmt, ast.Assign) and any(
                isinstance(t, ast.Name) and t.id == "operations" for t in stmt.targets
            ):
                value = stmt.value
            elif (
                isinstance(stmt, ast.AnnAssign)
                and isinstance(stmt.target, ast.Name)
                and stmt.target.id == "operations"
            ):
                value = stmt.value
            if isinstance(value, (ast.List, ast.Tuple)):
                return [el for el in value.elts if isinstance(el, ast.Call)]
    return []


def _contains_clearing_statement(node: ast.AST) -> bool:
    return any(
        isinstance(child, ast.Constant)
        and isinstance(child.value, str)
        and CLEARING_STATEMENT.search(child.value)
        for child in ast.walk(node)
    )


def _main_argument(call: ast.Call) -> ast.expr | None:
    """The forward code of RunPython or SQL of RunSQL, positional or by keyword."""
    if call.args:
        return call.args[0]
    keyword = "sql" if _operation_name(call) == "RunSQL" else "code"
    return next((kw.value for kw in call.keywords if kw.arg == keyword), None)


def _is_noop(call: ast.Call) -> bool:
    first = _main_argument(call)
    return isinstance(first, ast.Attribute) and first.attr == "noop"


def _function_defs(tree: ast.Module) -> dict[str, ast.FunctionDef]:
    return {n.name: n for n in tree.body if isinstance(n, ast.FunctionDef)}


def _is_clearing_step(call: ast.Call, functions: dict[str, ast.FunctionDef]) -> bool:
    name = _operation_name(call)
    code = _main_argument(call)
    if name == "RunSQL":
        return code is not None and _contains_clearing_statement(code)
    if name == "RunPython" and isinstance(code, ast.Name):
        function = functions.get(code.id)
        return function is not None and _contains_clearing_statement(function)
    return False


def check_source(source: str, path: str) -> list[Finding]:
    """Return the data-then-DDL findings of one migration's source."""
    if ALLOW_MARKER.search(source):
        return []
    tree = ast.parse(source, filename=path)
    functions = _function_defs(tree)
    findings: list[Finding] = []
    pending: ast.Call | None = None
    for call in _operations(tree):
        name = _operation_name(call)
        if _is_clearing_step(call, functions):
            pending = None
        elif name in DATA_OPERATIONS:
            if not _is_noop(call):
                pending = pending or call
        elif name in SCHEMA_OPERATIONS and pending is not None:
            findings.append(
                Finding(path, _operation_name(pending), pending.lineno, name, call.lineno)
            )
            pending = None
    return findings


def check_files(paths: Iterable[Path]) -> list[Finding]:
    findings: list[Finding] = []
    for path in paths:
        try:
            display = str(path.resolve().relative_to(REPO_ROOT))
        except ValueError:
            display = str(path)
        findings.extend(check_source(path.read_text(encoding="utf-8"), display))
    return findings


def changed_migrations(base: str, root: Path = REPO_ROOT) -> list[Path]:
    """Migration files added or modified between ``base`` and HEAD.

    ``--no-renames`` makes a renumbered migration count as added, so it is
    checked like a new one.
    """
    result = subprocess.run(
        ["git", "diff", "--name-only", "--no-renames", "--diff-filter=AM", f"{base}...HEAD"],
        cwd=root, check=True, capture_output=True, text=True,
    )
    return [
        root / line
        for line in result.stdout.splitlines()
        if MIGRATION_PATH.search(line)
    ]


def all_migrations() -> list[Path]:
    return sorted(
        p for p in (REPO_ROOT / "backend").glob("*/migrations/[0-9][0-9][0-9][0-9]_*.py")
    )


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("paths", nargs="*", type=Path, help="migration files to check")
    parser.add_argument("--base", help="check migrations added or changed since this git ref")
    parser.add_argument("--all", action="store_true", help="check every backend migration")
    args = parser.parse_args(argv)

    paths = list(args.paths)
    if args.base:
        paths += changed_migrations(args.base)
    if args.all:
        paths += all_migrations()
    findings = check_files(paths)
    for finding in findings:
        print(finding.render())
    if findings:
        print(
            "\nA data step followed by DDL fails on PostgreSQL with pending trigger events. "
            "Split the DDL into a separate migration, or add a PostgreSQL-only "
            "'SET CONSTRAINTS ALL IMMEDIATE' step before it. See "
            ".claude/skills/django-migration/SKILL.md (section 3).",
            file=sys.stderr,
        )
        return 1
    print(f"Checked {len(paths)} migration file(s): no data-then-DDL findings.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
