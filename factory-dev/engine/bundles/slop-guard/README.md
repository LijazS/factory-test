# slop-guard

Catches the shortcuts AI-written code takes to pass tests. A deterministic script: no model, no network, no write access. Design: BUNDLES.md section 2.4.

Runtime: `script` (runs `main.py`, which calls `rules.py`). Input: `$INPUT_JSON`, `$WORKSPACE`, optional `$BASE_SHA`. Output: `$OUTPUT_DIR/result.json`.

## What it checks

The change is `git diff --unified=0 <base>` plus untracked files (read whole). The base is `$BASE_SHA`, default `HEAD`, so uncommitted work is checked. Only **added** lines are judged (deleted lines matter for test tampering). `.claude/` and golden-case fixtures under `bundles/*/tests/*/files/` are ignored.

Languages are chosen by file extension: py, js/ts/jsx/tsx, java, go, cs, rb. Other files get the language-free rules (secrets, unlinked to-dos, oversized, test tampering by file name).

| Rule | Blocks? | Flags | Example |
|---|---|---|---|
| `swallowed-exceptions` | yes | empty catch block (`{}` or only a comment); `except:` / `except Exception:` with only `pass`; Ruby `rescue` with nothing or `nil`; Go `if err != nil {}` | `catch (e) {}` |
| `swallowed-exceptions` | warning | a catch-all whose only statement is a log call | `catch (e) { console.error(e) }` |
| `loosened-types` | yes | `: any`, `as any`, `as unknown as` (ts/tsx), `@ts-ignore`, `@ts-nocheck`, `# type: ignore`, `@SuppressWarnings`, `//nolint` | `const x = y as any` |
| `loosened-types` | warning | `# noqa` | `import os  # noqa` |
| `test-tampering` | yes | a deleted test file (unless the same file name is added elsewhere: a move); a test file whose assertion lines (`assert*`, `expect(`) drop net; added `.skip(`, `.only(`, `xit(`, `@Disabled`, `@Ignore`, `pytest.mark.skip`, `t.Skip(` | `it.skip("works", ...)` |
| `hard-coded-secrets` | yes | AWS access key ids (`AKIA` + 16 characters), PEM private key headers, `ghp_` and `github_pat_` tokens, `password`/`secret`/`token`/`api_key` assigned a quoted literal of 8+ characters. Placeholders are skipped: `example`, `changeme`, `xxx`, `${`, `<`, `os.environ` and similar | a config line that sets `api_key` to a quoted string |
| `oversized-change` | yes | added + deleted lines over `max_lines_changed` (default 800), or changed files over `max_files_changed` (default 40) | a 1,200-line diff |
| `todo-without-link` | warning | a TODO or FIXME without an issue number such as `#123` or a URL on the same line | `TODO: tidy` is flagged, `TODO(#123): tidy` is not |

Test files: a code file under a `test`, `tests`, `__tests__` or `spec` folder, or named `test_*`, `*_test.*`, `*.test.*`, `*.spec.*`, `*Test.java` / `*Tests.cs`.

Limits come from `config.policies.limits` in `input.json`.

## Silencing a false positive

Put a comment on the same line as the finding:

```
except Exception:  # slop-guard: allow swallowed-exceptions
```

Several rules: `slop-guard: allow loosened-types, todo-without-link`. `allow all` silences every rule on that line. For a catch block, the finding sits on the line with `catch` / `except`. For a net assertion drop, one allow comment for `test-tampering` anywhere on an added line of that file is enough. A deleted test file cannot be silenced: restore it, or move it.

## Using it

As a bundle: `bundles.verify.use: core/slop-guard@1` (the runner sets `WORKSPACE`).

From another bundle or check:

```python
from rules import check
findings = check(workspace, base=None, limits={"max_lines_changed": 400})
blocking = [f for f in findings if f.blocking]
```

From the command line: `WORKSPACE=. python3 rules.py` prints `path:line: [rule] message` and exits 1 when something blocks.

## Output

| Field | Value |
|---|---|
| `status` | `success` when nothing blocks, else `needs_human`; `failed` when git cannot be read |
| `findings[]` | `fingerprint` (sha1 of rule, path and line text, so it survives line moves), `severity` (`high` blocking, `low` warning), `title`, `evidence` (`path:line`) |
| `checks[]` | `{name: "slop-guard", passed}` |
| `metrics.slop_per_1000_lines` | findings (including warnings) per 1,000 changed lines |

## Limits of the rules

Braces inside strings are not understood, so odd one-line catch bodies can be misjudged. Snapshot rewrites, dependency checks and duplicate-block detection from BUNDLES.md are not implemented yet.

## Golden cases

`tests/<case>/` holds `input.json`, `files/` (copied into a fresh git repo as new files) and `expected.json` (`status`, `rules`, `evidence`). Cases: `clean-change`, `empty-catch`, `skipped-test`, `secret`, `oversized`.
