import subprocess
import tempfile
import unittest
from pathlib import Path

from scripts.ci.check_migration_data_then_ddl import (
    REPO_ROOT,
    changed_migrations,
    check_files,
    check_source,
    main,
)

HEADER = "from django.db import migrations, models\n\n\ndef forward(apps, schema_editor):\n    pass\n\n"


def _migration(operations: str, extra: str = "") -> str:
    return (
        f"{HEADER}{extra}\nclass Migration(migrations.Migration):\n"
        f"    operations = [\n{operations}\n    ]\n"
    )


RUN_PYTHON = "        migrations.RunPython(forward, reverse_code=migrations.RunPython.noop),\n"
ADD_CONSTRAINT = (
    "        migrations.AddConstraint(model_name='m', "
    "constraint=models.UniqueConstraint(fields=('a',), name='u')),\n"
)
ADD_FIELD = "        migrations.AddField(model_name='m', name='f', field=models.IntegerField(null=True)),\n"


class CheckMigrationDataThenDdlTests(unittest.TestCase):
    def test_run_python_then_add_constraint_is_reported_with_pair(self) -> None:
        findings = check_source(_migration(RUN_PYTHON + ADD_CONSTRAINT), "farm/migrations/0001_x.py")
        self.assertEqual(len(findings), 1)
        finding = findings[0]
        self.assertEqual(
            (finding.path, finding.data_operation, finding.schema_operation),
            ("farm/migrations/0001_x.py", "RunPython", "AddConstraint"),
        )
        self.assertIn("RunPython", finding.render())
        self.assertIn("AddConstraint", finding.render())
        self.assertIn("farm/migrations/0001_x.py", finding.render())

    def test_run_sql_then_alter_field_is_reported(self) -> None:
        ops = "        migrations.RunSQL('UPDATE t SET a = 1'),\n" + (
            "        migrations.AlterField(model_name='m', name='f', field=models.IntegerField()),\n"
        )
        findings = check_source(_migration(ops), "m.py")
        self.assertEqual([(f.data_operation, f.schema_operation) for f in findings],
                         [("RunSQL", "AlterField")])

    def test_pure_schema_migration_passes(self) -> None:
        self.assertEqual(check_source(_migration(ADD_FIELD + ADD_CONSTRAINT), "m.py"), [])

    def test_schema_before_data_passes(self) -> None:
        self.assertEqual(check_source(_migration(ADD_FIELD + RUN_PYTHON), "m.py"), [])

    def test_data_step_only_passes(self) -> None:
        self.assertEqual(check_source(_migration(RUN_PYTHON), "m.py"), [])

    def test_noop_data_step_is_not_a_data_write(self) -> None:
        noop = "        migrations.RunPython(migrations.RunPython.noop, migrations.RunPython.noop),\n"
        self.assertEqual(check_source(_migration(noop + ADD_CONSTRAINT), "m.py"), [])

    def test_set_constraints_run_sql_clears_finding(self) -> None:
        clear = "        migrations.RunSQL('SET CONSTRAINTS ALL IMMEDIATE'),\n"
        self.assertEqual(check_source(_migration(RUN_PYTHON + clear + ADD_CONSTRAINT), "m.py"), [])

    def test_set_constraints_inside_run_python_function_clears_finding(self) -> None:
        extra = (
            "def fire(apps, schema_editor):\n"
            "    schema_editor.execute('SET CONSTRAINTS ALL IMMEDIATE')\n\n"
        )
        fire = "        migrations.RunPython(fire, reverse_code=migrations.RunPython.noop),\n"
        self.assertEqual(
            check_source(_migration(RUN_PYTHON + fire + ADD_CONSTRAINT, extra), "m.py"), []
        )

    def test_keyword_arguments_are_read_like_positional_ones(self) -> None:
        noop = "        migrations.RunPython(code=migrations.RunPython.noop),\n"
        self.assertEqual(check_source(_migration(noop + ADD_CONSTRAINT), "m.py"), [])
        sql_noop = "        migrations.RunSQL(sql=migrations.RunSQL.noop),\n"
        self.assertEqual(check_source(_migration(sql_noop + ADD_CONSTRAINT), "m.py"), [])
        clear = "        migrations.RunSQL(sql='SET CONSTRAINTS ALL IMMEDIATE'),\n"
        self.assertEqual(check_source(_migration(RUN_PYTHON + clear + ADD_CONSTRAINT), "m.py"), [])
        extra = (
            "def fire(apps, schema_editor):\n"
            "    schema_editor.execute('SET CONSTRAINTS ALL IMMEDIATE')\n\n"
        )
        fire = "        migrations.RunPython(code=fire, reverse_code=migrations.RunPython.noop),\n"
        self.assertEqual(
            check_source(_migration(RUN_PYTHON + fire + ADD_CONSTRAINT, extra), "m.py"), []
        )

    def test_clearing_step_before_data_step_does_not_clear(self) -> None:
        clear = "        migrations.RunSQL('SET CONSTRAINTS ALL IMMEDIATE'),\n"
        self.assertEqual(len(check_source(_migration(clear + RUN_PYTHON + ADD_CONSTRAINT), "m.py")), 1)

    def test_allowlist_marker_clears_finding(self) -> None:
        source = "# migration-check: data-then-ddl reviewed (#2726)\n" + _migration(
            RUN_PYTHON + ADD_CONSTRAINT
        )
        self.assertEqual(check_source(source, "m.py"), [])

    def test_existing_migration_0201_passes(self) -> None:
        paths = sorted((REPO_ROOT / "backend/farm/migrations").glob("0201_*.py"))
        self.assertTrue(paths)
        self.assertEqual(check_files(paths), [])


class CommandLineTests(unittest.TestCase):
    def test_main_exit_codes_for_given_paths(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "0002_bad.py"
            good = Path(tmp) / "0003_good.py"
            bad.write_text(_migration(RUN_PYTHON + ADD_CONSTRAINT), encoding="utf-8")
            good.write_text(_migration(ADD_FIELD), encoding="utf-8")
            self.assertEqual(main([str(good)]), 0)
            self.assertEqual(main([str(good), str(bad)]), 1)

    def test_changed_migrations_lists_only_added_or_changed_migration_files(self) -> None:
        # changed_migrations runs git in REPO_ROOT; HEAD..HEAD is empty everywhere.
        self.assertEqual(changed_migrations("HEAD"), [])

    def test_changed_migrations_includes_a_renumbered_and_edited_migration(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            def git(*args: str) -> None:
                subprocess.run(
                    ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args],
                    cwd=root, check=True, capture_output=True,
                )

            migrations_dir = root / "backend" / "farm" / "migrations"
            migrations_dir.mkdir(parents=True)
            old = migrations_dir / "0201_x.py"
            old.write_text(_migration(ADD_FIELD), encoding="utf-8")
            git("init", "-q")
            git("add", ".")
            git("commit", "-q", "-m", "base")
            git("tag", "base")
            new = migrations_dir / "0202_x.py"
            git("mv", str(old), str(new))
            new.write_text(_migration(ADD_FIELD + "\n"), encoding="utf-8")
            git("commit", "-q", "-am", "renumber")
            self.assertEqual(changed_migrations("base", root), [root / "backend/farm/migrations/0202_x.py"])


if __name__ == "__main__":
    unittest.main()
