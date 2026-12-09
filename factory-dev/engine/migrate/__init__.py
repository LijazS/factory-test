"""GitLab CI to GitHub Actions converter (deterministic, stdlib + PyYAML).

`convert(repo)` reads `.gitlab-ci.yml` and its `include: local:` files and returns the workflow files, a mapping report
(`migration-report.json`) and `MIGRATION.md`. Every construct found is marked mapped, approximated or unmapped.
Written fresh for the factory; mappings from the owner's original harness can be merged in later (see the migrate-ci bundle README).
"""
from .convert import convert, write_outputs, migration_input, MigrationError  # noqa: F401
