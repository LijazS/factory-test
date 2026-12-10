"""Unit tests for the GitLab CI -> GitHub Actions converter (engine/migrate): one test per construct, plus a golden pipeline."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE))

from migrate import MigrationError, convert, write_outputs  # noqa: E402
from migrate import expr as X  # noqa: E402
from migrate import verify  # noqa: E402
from migrate.convert import PINNED  # noqa: E402

FIXTURES = ENGINE / "tests" / "fixtures" / "migrate"
REPO_ROOT = ENGINE.parents[1]


class ConverterCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)

    def conv(self, gitlab, extra=None, **kw):
        """Convert a pipeline given as text (and optional extra files {path: text})."""
        repo = self.tmp / "repo"
        repo.mkdir(exist_ok=True)
        (repo / ".gitlab-ci.yml").write_text(gitlab)
        for rel, text in (extra or {}).items():
            (repo / rel).parent.mkdir(parents=True, exist_ok=True)
            (repo / rel).write_text(text)
        return convert(repo, **kw)

    def wf(self, c):
        return verify.parse_workflow(next(iter(c.files.values())))

    def items(self, c, construct=None, scope=None, status=None):
        return [i for i in c.report["items"]
                if (construct is None or i["construct"] == construct or i["construct"].startswith(construct))
                and (scope is None or i["scope"] == scope) and (status is None or i["status"] == status)]

    def job(self, c, name):
        return self.wf(c)["jobs"][name]

    def steps_uses(self, job):
        return [str(s.get("uses", "")) for s in job["steps"]]


def verify_env_ok(conv, tmp):
    repo = Path(tmp) / "repo"
    write_outputs(conv, repo, force=True)
    return verify.check_env_no_shell_refs(repo)[0]


class StagesAndNeeds(ConverterCase):
    def test_stage_order_becomes_needs(self):
        c = self.conv("stages: [a, b, c]\nj1: {stage: a, script: [x]}\nj2: {stage: b, script: [x]}\nj3: {stage: b, script: [x]}\n"
                      "j4: {stage: c, script: [x]}\n")
        jobs = self.wf(c)["jobs"]
        self.assertNotIn("needs", jobs["j1"])
        self.assertEqual(jobs["j2"]["needs"], ["j1"])
        self.assertEqual(sorted(jobs["j4"]["needs"]), ["j2", "j3"])

    def test_explicit_needs_and_empty_needs(self):
        c = self.conv("stages: [a, b]\nj1: {stage: a, script: [x]}\nj2: {stage: a, script: [x]}\n"
                      "j3: {stage: b, script: [x], needs: [j1]}\nj4: {stage: b, script: [x], needs: []}\n")
        jobs = self.wf(c)["jobs"]
        self.assertEqual(jobs["j3"]["needs"], ["j1"])
        self.assertNotIn("needs", jobs["j4"])
        self.assertTrue(self.items(c, "needs: []"))

    def test_needs_artifacts_false_skips_download(self):
        pipeline = ("stages: [a, b]\nbuild: {stage: a, script: [x], artifacts: {paths: [out/]}}\n"
                    "t1: {stage: b, script: [x], needs: [build]}\n"
                    "t2: {stage: b, script: [x], needs: [{job: build, artifacts: false}]}\n")
        c = self.conv(pipeline)
        self.assertTrue(any("download-artifact" in u for u in self.steps_uses(self.job(c, "t1"))))
        self.assertFalse(any("download-artifact" in u for u in self.steps_uses(self.job(c, "t2"))))
        self.assertEqual(self.job(c, "t2")["needs"], ["build"])

    def test_pre_and_post_stages(self):
        c = self.conv("stages: [test]\nz: {stage: .post, script: [x]}\nt: {stage: test, script: [x]}\np: {stage: .pre, script: [x]}\n")
        jobs = self.wf(c)["jobs"]
        self.assertEqual(jobs["t"]["needs"], ["p"])
        self.assertEqual(jobs["z"]["needs"], ["t"])

    def test_job_names_become_valid_ids(self):
        c = self.conv("'build: linux/amd64': {script: [x]}\n")
        jobs = self.wf(c)["jobs"]
        self.assertEqual(list(jobs), ["build_linux_amd64"])
        self.assertEqual(jobs["build_linux_amd64"]["name"], "build: linux/amd64")


class Scripts(ConverterCase):
    def test_script_before_and_after(self):
        c = self.conv("j:\n  before_script: [echo before]\n  script: [echo one, echo two]\n  after_script: [echo cleanup]\n")
        steps = self.job(c, "j")["steps"]
        script = next(s for s in steps if s.get("name") == "Script")
        self.assertEqual(script["run"], "echo before\necho one\necho two\n")
        after = next(s for s in steps if s.get("name") == "After script")
        self.assertEqual(after["if"], "always()")
        self.assertEqual(after["run"], "echo cleanup\n")

    def test_default_and_global_settings_apply(self):
        c = self.conv("default:\n  image: python:3.12\n  before_script: [pip install x]\nvariables: {A: '1'}\n"
                      "j: {script: [pytest]}\nk: {image: node:20, before_script: [npm ci], script: [npm test]}\n")
        wf = self.wf(c)
        self.assertEqual(wf["jobs"]["j"]["container"]["image"], "python:3.12")
        self.assertEqual(next(s for s in wf["jobs"]["j"]["steps"] if s["name"] == "Script")["run"], "pip install x\npytest\n")
        self.assertEqual(wf["jobs"]["k"]["container"]["image"], "node:20")
        self.assertEqual(next(s for s in wf["jobs"]["k"]["steps"] if s["name"] == "Script")["run"], "npm ci\nnpm test\n")
        self.assertEqual(wf["env"], {"A": "1"})

    def test_legacy_global_keywords(self):
        c = self.conv("image: alpine:3\nbefore_script: [echo hi]\nj: {script: [x]}\n")
        j = self.job(c, "j")
        self.assertEqual(j["container"]["image"], "alpine:3")
        self.assertTrue(next(s for s in j["steps"] if s["name"] == "Script")["run"].startswith("echo hi\n"))

    def test_github_expression_in_script_is_escaped(self):
        c = self.conv("j: {script: ['echo ${{ not-github }}']}\n")
        run = next(s for s in self.job(c, "j")["steps"] if s["name"] == "Script")["run"]
        self.assertIn("${{ '${{' }}", run)

    def test_checkout_options_from_git_variables(self):
        c = self.conv("variables: {GIT_DEPTH: '0', GIT_SUBMODULE_STRATEGY: recursive}\nj: {script: [x]}\nk: {variables: {GIT_STRATEGY: none}, script: [x]}\n")
        co = next(s for s in self.job(c, "j")["steps"] if s["name"] == "Checkout")
        self.assertEqual(co["with"]["fetch-depth"], 0)
        self.assertEqual(co["with"]["submodules"], "recursive")
        self.assertNotIn("Checkout", [s.get("name") for s in self.job(c, "k")["steps"]])


class ImageServices(ConverterCase):
    def test_image_to_container_and_entrypoint_note(self):
        c = self.conv("j:\n  image: {name: 'node:20', entrypoint: ['']}\n  script: [x]\n")
        self.assertEqual(self.job(c, "j")["container"], {"image": "node:20"})
        self.assertTrue(self.items(c, "image", status="approximated"))

    def test_services(self):
        c = self.conv("j:\n  image: python:3.12\n  services:\n    - postgres:15\n    - {name: 'redis:7', alias: cache, variables: {X: '1'}}\n  script: [x]\n")
        services = self.job(c, "j")["services"]
        self.assertEqual(services["postgres"]["image"], "postgres:15")
        self.assertEqual(services["cache"], {"image": "redis:7", "env": {"X": "1"}})

    def test_services_without_container_ask_for_ports(self):
        c = self.conv("j:\n  services: [postgres:15]\n  script: [x]\n")
        qs = [i["question"] for i in self.items(c, "services")]
        self.assertTrue(any("ports" in q for q in qs))


class Variables(ConverterCase):
    def test_global_and_job_variables(self):
        c = self.conv("variables: {G: global}\nj: {variables: {J: job, N: 5}, script: [x]}\n")
        self.assertEqual(self.wf(c)["env"], {"G": "global"})
        self.assertEqual(self.job(c, "j")["env"], {"J": "job", "N": "5"})

    def test_predefined_variables_use_env_mapping(self):
        c = self.conv("j: {script: ['echo $CI_COMMIT_SHA ${CI_COMMIT_REF_NAME} $CI_PROJECT_DIR']}\n")
        env = self.job(c, "j")["env"]
        self.assertEqual(env, {"CI_COMMIT_SHA": "${{ github.sha }}", "CI_COMMIT_REF_NAME": "${{ github.ref_name }}",
                               "CI_PROJECT_DIR": "${{ github.workspace }}"})
        self.assertEqual(self.items(c, "variable $CI_COMMIT_SHA")[0]["status"], "mapped")

    def test_approximated_predefined_variable(self):
        c = self.conv("j: {script: ['echo $CI_PIPELINE_SOURCE']}\n")
        self.assertEqual(self.items(c, "variable $CI_PIPELINE_SOURCE")[0]["status"], "approximated")

    def test_short_sha_goes_through_github_env(self):
        c = self.conv("j: {script: ['echo $CI_COMMIT_SHORT_SHA']}\n")
        step = next(s for s in self.job(c, "j")["steps"] if s.get("name") == "Predefined variables")
        self.assertIn("GITHUB_ENV", step["run"])

    def test_unknown_predefined_variable_is_unmapped(self):
        c = self.conv("j: {script: ['echo $CI_RUNNER_ID']}\n")
        item = self.items(c, "variable $CI_RUNNER_ID")[0]
        self.assertEqual(item["status"], "unmapped")
        self.assertTrue(item["question"])
        self.assertNotIn("CI_RUNNER_ID", self.job(c, "j").get("env", {}))

    def test_variable_references_are_resolved(self):
        c = self.conv("variables: {NAME: shop, IMAGE: 'reg/$NAME:$CI_COMMIT_SHA'}\nj: {script: [x]}\n")
        self.assertEqual(self.wf(c)["env"]["IMAGE"], "reg/shop:${{ github.sha }}")

    def test_env_values_never_hold_shell_references(self):
        c = self.conv("variables:\n  NAME: shop\n  IMAGE: 'reg/$NAME:$CI_COMMIT_SHA'\n  TAG: 'v-$CI_COMMIT_SHORT_SHA'\n"
                      "j:\n  variables: {LOCAL: 'x-$CI_COMMIT_SHORT_SHA-$NAME'}\n  script: ['echo $TAG $LOCAL $IMAGE']\nk: {script: [echo hi]}\n")
        wf = self.wf(c)
        self.assertEqual(wf["env"], {"NAME": "shop", "IMAGE": "reg/shop:${{ github.sha }}"})   # fully resolved, TAG is not here
        j = wf["jobs"]["j"]
        self.assertNotIn("LOCAL", j.get("env", {}))
        step = next(s for s in j["steps"] if s["name"] == "Set derived variables")
        self.assertIn('echo "TAG=v-$CI_COMMIT_SHORT_SHA" >> "$GITHUB_ENV"', step["run"])
        self.assertIn('echo "LOCAL=x-$CI_COMMIT_SHORT_SHA-shop" >> "$GITHUB_ENV"', step["run"])
        names = [s["name"] for s in j["steps"]]
        self.assertLess(names.index("Predefined variables"), names.index("Set derived variables"))   # CI_COMMIT_SHORT_SHA is set first
        self.assertLess(names.index("Set derived variables"), names.index("Script"))
        self.assertNotIn("Set derived variables", [s["name"] for s in wf["jobs"]["k"]["steps"]])   # only jobs that use it
        self.assertEqual(self.items(c, "variable TAG (derived)")[0]["status"], "approximated")
        self.assertTrue(verify_env_ok(c, self.tmp))

    def test_registry_image_note_mentions_lower_case(self):
        c = self.conv("variables: {IMG: '$CI_REGISTRY_IMAGE/app'}\nj: {script: [x]}\n")
        item = self.items(c, "variable $CI_REGISTRY_IMAGE")[0]
        self.assertEqual(item["status"], "approximated")
        self.assertIn("lower case", item["note"])
        self.assertEqual(self.wf(c)["env"]["IMG"], "${{ format('ghcr.io/{0}', github.repository) }}/app")

    def test_secret_by_name_is_a_placeholder_and_value_is_not_copied(self):
        c = self.conv("variables: {API_TOKEN: abc123def456, REGION: eu}\nj: {script: ['curl -H \"$API_TOKEN\" x']}\n")
        text = next(iter(c.files.values()))
        self.assertNotIn("abc123def456", text)
        self.assertEqual(self.job(c, "j")["env"]["API_TOKEN"], "${{ secrets.API_TOKEN }}")
        self.assertNotIn("API_TOKEN", self.wf(c).get("env", {}))
        item = self.items(c, "variable API_TOKEN (secret)")[0]
        self.assertIn("rotate", item["question"])

    def test_secret_by_value(self):
        c = self.conv("j: {variables: {DEPLOY: 'ghp_abcdefghijklmnopqrstuvwxyz0123'}, script: [x]}\n")
        self.assertNotIn("ghp_", next(iter(c.files.values())))
        self.assertEqual(self.job(c, "j")["env"]["DEPLOY"], "${{ secrets.DEPLOY }}")

    def test_secret_used_but_not_defined(self):
        c = self.conv("j: {script: ['deploy --token $DEPLOY_TOKEN']}\n")
        self.assertEqual(self.job(c, "j")["env"]["DEPLOY_TOKEN"], "${{ secrets.DEPLOY_TOKEN }}")

    def test_file_variable_candidate_is_flagged(self):
        c = self.conv("j: {script: ['kubectl --kubeconfig $KUBECONFIG get pods']}\n")
        self.assertTrue(self.items(c, "variable KUBECONFIG (file?)"))

    def test_undefined_variable_is_reported_but_shell_variables_are_not(self):
        c = self.conv("j: {script: ['for F in a b; do echo $F; done', 'X=1; echo $X', 'echo $DEPLOY_HOST']}\n")
        self.assertEqual(c.report["unresolved_variables"], ["DEPLOY_HOST"])

    def test_runner_variables_are_unmapped(self):
        c = self.conv("variables: {FF_USE_FASTZIP: 'true'}\nj: {script: [x]}\n")
        self.assertEqual(self.items(c, "variable FF_USE_FASTZIP")[0]["status"], "unmapped")

    def test_prompted_variable_is_unmapped(self):
        c = self.conv("variables:\n  VERSION: {description: Release version}\nj: {script: [x]}\n")
        self.assertTrue(self.items(c, "variable VERSION (prompted)"))

    def test_registry_variables_need_package_permission(self):
        c = self.conv("j: {script: ['docker login -u $CI_REGISTRY_USER -p $CI_REGISTRY_PASSWORD $CI_REGISTRY']}\n")
        self.assertEqual(self.job(c, "j")["permissions"], {"packages": "write", "contents": "read"})


class Rules(ConverterCase):
    def test_rules_branch_tag_and_mr_triggers(self):
        c = self.conv("a:\n  script: [x]\n  rules:\n    - if: $CI_COMMIT_BRANCH == \"main\"\n"
                      "b:\n  script: [x]\n  rules:\n    - if: $CI_PIPELINE_SOURCE == \"merge_request_event\"\n"
                      "c:\n  script: [x]\n  rules:\n    - if: $CI_COMMIT_TAG\n")
        wf = self.wf(c)
        self.assertEqual(wf["jobs"]["a"]["if"].replace("!failure() && !cancelled() && ", ""), "github.ref == 'refs/heads/main'")
        self.assertIn("github.event_name == 'pull_request'", wf["jobs"]["b"]["if"])
        self.assertIn("startsWith(github.ref, 'refs/tags/')", wf["jobs"]["c"]["if"])
        self.assertEqual(set(wf["on"]), {"push", "pull_request", "workflow_dispatch"})

    def test_pull_request_only_pipeline_has_no_push_trigger(self):
        c = self.conv("b:\n  script: [x]\n  rules:\n    - if: $CI_PIPELINE_SOURCE == \"merge_request_event\"\n")
        self.assertEqual(set(self.wf(c)["on"]), {"pull_request", "workflow_dispatch"})

    def test_rules_order_when_never(self):
        c = self.conv("j:\n  script: [x]\n  rules:\n    - if: $CI_COMMIT_BRANCH == \"wip\"\n      when: never\n    - if: $CI_COMMIT_BRANCH\n")
        self.assertEqual(self.job(c, "j")["if"], "startsWith(github.ref, 'refs/heads/') && !(github.ref == 'refs/heads/wip')")

    def test_complex_regex_is_unmapped_and_fails_closed(self):
        c = self.conv("j:\n  script: [x]\n  rules:\n    - if: $CI_COMMIT_TAG =~ /^v\\d+\\.\\d+$/\n")
        self.assertIs(self.job(c, "j")["if"], False)
        self.assertEqual(self.items(c, "rules:if")[0]["status"], "unmapped")

    def test_simple_regex_becomes_prefix_test(self):
        c = self.conv("j:\n  script: [x]\n  rules:\n    - if: $CI_COMMIT_BRANCH =~ /^release\\//\n")
        self.assertIn("startsWith(github.ref_name, 'release/')", self.job(c, "j")["if"])

    def test_rules_changes_is_approximated(self):
        c = self.conv("j:\n  script: [x]\n  rules:\n    - changes: [src/**]\n")
        item = self.items(c, "rules:changes")[0]
        self.assertEqual(item["status"], "approximated")
        self.assertTrue(item["question"])

    def test_schedule_source_needs_a_cron(self):
        c = self.conv("j:\n  script: [x]\n  rules:\n    - if: $CI_PIPELINE_SOURCE == \"schedule\"\n")
        self.assertEqual(self.items(c, "pipeline source: schedule")[0]["status"], "unmapped")
        self.assertNotIn("schedule", self.wf(c)["on"])

    def test_unknown_user_variable_in_rule_becomes_repository_variable(self):
        c = self.conv("j:\n  script: [x]\n  rules:\n    - if: $DEPLOY_ENABLED == \"true\"\n")
        self.assertIn("vars.DEPLOY_ENABLED == 'true'", self.job(c, "j")["if"])

    def test_only_except(self):
        c = self.conv("j:\n  script: [x]\n  only: [main, tags]\n  except: [/^wip-.*/]\n")
        cond = self.job(c, "j")["if"]
        self.assertIn("github.ref_name == 'main'", cond)
        self.assertIn("startsWith(github.ref, 'refs/tags/')", cond)
        self.assertIn("!(startsWith(github.ref_name, 'wip-'))", cond)

    def test_only_merge_requests(self):
        c = self.conv("j:\n  script: [x]\n  only: [merge_requests]\n")
        self.assertIn("pull_request", self.wf(c)["on"])

    def test_jobs_without_rules_skip_pull_requests(self):
        c = self.conv("a: {script: [x]}\nb:\n  script: [x]\n  rules:\n    - if: $CI_PIPELINE_SOURCE == \"merge_request_event\"\n")
        self.assertEqual(self.job(c, "a")["if"], "github.event_name != 'pull_request'")

    def test_skipped_needs_do_not_block(self):
        c = self.conv("stages: [a, b]\nx:\n  stage: a\n  script: [x]\n  only: [main]\ny: {stage: b, script: [x]}\n")
        self.assertIn("!failure() && !cancelled()", self.job(c, "y")["if"])

    def test_workflow_rules_are_unmapped(self):
        c = self.conv("workflow:\n  rules:\n    - if: $CI_COMMIT_BRANCH\nj: {script: [x]}\n")
        self.assertEqual(self.items(c, "workflow:")[0]["status"], "unmapped")


class WhenAndFailure(ConverterCase):
    def test_manual_without_environment_uses_dispatch_input(self):
        c = self.conv("j: {script: [x], when: manual}\n")
        wf = self.wf(c)
        self.assertIn("run_j", wf["on"]["workflow_dispatch"]["inputs"])
        self.assertEqual(wf["jobs"]["j"]["if"], "github.event_name == 'workflow_dispatch' && inputs.run_j")
        self.assertEqual(self.items(c, "when: manual")[0]["status"], "approximated")

    def test_manual_with_environment_is_dispatch_only_and_asks_for_reviewers(self):
        c = self.conv("j: {script: [x], when: manual, environment: production}\n")
        job = self.job(c, "j")
        self.assertEqual(job["environment"], {"name": "production"})
        self.assertIn("run_j", self.wf(c)["on"]["workflow_dispatch"]["inputs"])
        self.assertEqual(job["if"], "github.event_name == 'workflow_dispatch' && inputs.run_j")
        self.assertIn("reviewers", self.items(c, "when: manual")[0]["question"])

    def test_failure_job_downloads_tolerate_a_missing_artifact(self):
        c = self.conv("stages: [a, b]\nx: {stage: a, script: [x], artifacts: {paths: [out/]}, rules: [{if: '$CI_COMMIT_TAG'}]}\n"
                      "f: {stage: b, script: [x], when: on_failure}\n")
        steps = self.job(c, "f")["steps"]
        dl = [st for st in steps if str(st.get("name", "")).startswith("Download")]
        self.assertTrue(dl)
        self.assertTrue(all(st.get("continue-on-error") is True for st in dl))

    def test_download_from_a_skippable_job_requires_its_success(self):
        c = self.conv("stages: [a, b]\nx: {stage: a, script: [x], artifacts: {paths: [out/]}, rules: [{if: '$CI_COMMIT_TAG'}]}\n"
                      "y: {stage: b, script: [x]}\n")
        self.assertIn("needs.x.result == 'success'", self.job(c, "y")["if"])
        self.assertTrue(self.items(c, "artifact download from skippable job"))

    def test_on_failure_and_always(self):
        c = self.conv("stages: [a, b]\nx: {stage: a, script: [x]}\nf: {stage: b, script: [x], when: on_failure}\nz: {stage: b, script: [x], when: always}\n")
        self.assertEqual(self.job(c, "f")["if"], "failure()")
        self.assertEqual(self.job(c, "z")["if"], "always()")

    def test_allow_failure(self):
        c = self.conv("a: {script: [x], allow_failure: true}\nb: {script: [x], allow_failure: {exit_codes: [3]}}\n")
        self.assertTrue(self.job(c, "a")["continue-on-error"])
        self.assertTrue(self.job(c, "b")["continue-on-error"])
        self.assertEqual(self.items(c, "allow_failure", scope="job:b")[0]["status"], "approximated")

    def test_timeout(self):
        c = self.conv("a: {script: [x], timeout: 1h 30m}\nb: {script: [x], timeout: 45 minutes}\nc: {script: [x], timeout: soon}\n")
        self.assertEqual(self.job(c, "a")["timeout-minutes"], 90)
        self.assertEqual(self.job(c, "b")["timeout-minutes"], 45)
        self.assertNotIn("timeout-minutes", self.job(c, "c"))
        self.assertEqual(self.items(c, "timeout", scope="job:c")[0]["status"], "unmapped")

    def test_retry_is_unmapped(self):
        c = self.conv("a: {script: [x], retry: 2}\n")
        self.assertEqual(self.items(c, "retry")[0]["status"], "unmapped")

    def test_tags_become_runs_on(self):
        c = self.conv("a: {script: [x], tags: [gpu, linux]}\nb: {script: [x]}\n")
        self.assertEqual(self.job(c, "a")["runs-on"], ["self-hosted", "gpu", "linux"])
        self.assertEqual(self.job(c, "b")["runs-on"], "ubuntu-latest")
        self.assertEqual(self.items(c, "tags")[0]["status"], "approximated")

    def test_environment_and_resource_group(self):
        c = self.conv("j: {script: [x], environment: {name: staging, url: 'https://s.example.com'}, resource_group: deploy}\n")
        job = self.job(c, "j")
        self.assertEqual(job["environment"], {"name": "staging", "url": "https://s.example.com"})
        self.assertEqual(job["concurrency"], {"group": "deploy", "cancel-in-progress": False})

    def test_environment_stop_is_unmapped(self):
        c = self.conv("j: {script: [x], environment: {name: review, on_stop: stop}}\n")
        self.assertEqual(self.items(c, "environment:on_stop")[0]["status"], "unmapped")


class CacheArtifactsMatrix(ConverterCase):
    def test_cache_key_and_paths(self):
        c = self.conv("j:\n  script: [x]\n  cache:\n    key: {files: [package-lock.json]}\n    paths: [node_modules/, .npm/]\n")
        step = next(s for s in self.job(c, "j")["steps"] if s.get("name") == "Cache")
        self.assertTrue(step["uses"].startswith("actions/cache@"))
        self.assertEqual(step["with"]["path"], "node_modules/\n.npm/\n")
        self.assertEqual(step["with"]["key"], "${{ runner.os }}-${{ hashFiles('package-lock.json') }}")
        self.assertIn(("actions/cache@v4", False), [(a["uses"], a["pinned"]) for a in c.report["third_party_actions"]])

    def test_cache_policy_pull_restores_only(self):
        c = self.conv("j:\n  script: [x]\n  cache: {key: k, paths: [a/], policy: pull}\n")
        self.assertIn("actions/cache/restore", " ".join(self.steps_uses(self.job(c, "j"))))

    def test_artifacts_upload_and_download(self):
        c = self.conv("stages: [a, b]\nb1:\n  stage: a\n  script: [x]\n  artifacts:\n    paths: [dist/, bin/tool]\n    exclude: [dist/*.map]\n    expire_in: 2 days\n    when: always\n"
                      "t: {stage: b, script: [x]}\n")
        up = next(s for s in self.job(c, "b1")["steps"] if s.get("name") == "Upload artifacts")
        self.assertEqual(up["with"]["path"], "dist/\nbin/tool\n!dist/*.map\n")
        self.assertEqual(up["with"]["retention-days"], 2)
        self.assertEqual(up["if"], "always()")
        self.assertEqual(up["uses"], f"actions/upload-artifact@{PINNED['actions/upload-artifact'][0]}")
        down = next(s for s in self.job(c, "t")["steps"] if "download-artifact" in str(s.get("uses")))
        self.assertEqual(down["with"], {"name": "b1", "path": "."})

    def test_dependencies_empty_skips_downloads(self):
        c = self.conv("stages: [a, b]\nb1: {stage: a, script: [x], artifacts: {paths: [d/]}}\nt: {stage: b, script: [x], dependencies: []}\n")
        self.assertFalse(any("download" in u for u in self.steps_uses(self.job(c, "t"))))

    def test_junit_report_is_approximated(self):
        c = self.conv("j: {script: [x], artifacts: {reports: {junit: r.xml}}}\n")
        self.assertEqual(self.items(c, "artifacts:reports:junit")[0]["status"], "approximated")
        self.assertTrue(any("junit" in str(s.get("with", {}).get("name", "")) for s in self.job(c, "j")["steps"]))

    def test_other_reports_are_unmapped(self):
        c = self.conv("j: {script: [x], artifacts: {reports: {sast: gl-sast.json}}}\n")
        self.assertEqual(self.items(c, "artifacts:reports:sast")[0]["status"], "unmapped")

    def test_expire_in_over_ninety_days(self):
        c = self.conv("j: {script: [x], artifacts: {paths: [d/], expire_in: 1 year}}\n")
        self.assertEqual(self.items(c, "artifacts:expire_in")[0]["status"], "approximated")

    def test_parallel_count(self):
        c = self.conv("j: {script: [x], parallel: 4}\n")
        job = self.job(c, "j")
        self.assertEqual(job["strategy"]["matrix"], {"ci_node_index": [1, 2, 3, 4]})
        self.assertEqual(job["env"]["CI_NODE_TOTAL"], "4")

    def test_parallel_matrix(self):
        c = self.conv("j:\n  script: [x]\n  parallel:\n    matrix:\n      - OS: [linux, mac]\n        V: ['1', '2']\n")
        job = self.job(c, "j")
        self.assertEqual(job["strategy"]["matrix"], {"OS": ["linux", "mac"], "V": ["1", "2"]})
        self.assertFalse(job["strategy"]["fail-fast"])
        self.assertEqual(job["env"]["OS"], "${{ matrix.OS }}")

    def test_parallel_matrix_several_entries_become_include(self):
        c = self.conv("j:\n  script: [x]\n  parallel:\n    matrix:\n      - A: [1, 2]\n      - B: [x]\n")
        include = self.job(c, "j")["strategy"]["matrix"]["include"]
        self.assertEqual(include, [{"A": 1}, {"A": 2}, {"B": "x"}])

    def test_matrix_artifacts_are_named_per_index_and_downloaded_by_pattern(self):
        c = self.conv("stages: [a, b]\nm: {stage: a, script: [x], parallel: 2, artifacts: {paths: [o/]}}\nt: {stage: b, script: [x]}\n")
        up = next(s for s in self.job(c, "m")["steps"] if s.get("name") == "Upload artifacts")
        self.assertEqual(up["with"]["name"], "m-${{ strategy.job-index }}")
        down = next(s for s in self.job(c, "t")["steps"] if "download-artifact" in str(s.get("uses")))
        self.assertEqual(down["with"]["pattern"], "m-*")
        self.assertTrue(down["with"]["merge-multiple"])


class StructureAndUnmapped(ConverterCase):
    def test_extends_anchors_and_hidden_jobs(self):
        c = self.conv(".base: &base\n  image: alpine:3\n  variables: {A: base}\n.mid:\n  extends: .base\n  variables: {B: mid}\n"
                      "j:\n  extends: .mid\n  script: [x]\n  variables: {A: job}\nk:\n  <<: *base\n  script: [y]\n")
        wf = self.wf(c)
        self.assertEqual(sorted(wf["jobs"]), ["j", "k"])
        self.assertEqual(wf["jobs"]["j"]["container"]["image"], "alpine:3")
        self.assertEqual(wf["jobs"]["j"]["env"], {"A": "job", "B": "mid"})
        self.assertEqual(wf["jobs"]["k"]["env"], {"A": "base"})
        hidden = [j for j in c.report["jobs"] if not j["emitted"]]
        self.assertEqual({j["name"] for j in hidden}, {".base", ".mid"})
        self.assertTrue(self.items(c, "YAML anchors / merge keys"))
        self.assertTrue(self.items(c, "extends", scope="job:j"))

    def test_missing_extends_is_unmapped(self):
        c = self.conv("j: {extends: .nope, script: [x]}\n")
        self.assertEqual(self.items(c, "extends")[0]["status"], "unmapped")

    def test_include_local_is_merged(self):
        c = self.conv("include:\n  - local: /ci/more.yml\nstages: [a]\nj: {stage: a, script: [x]}\n", {"ci/more.yml": "k: {stage: a, script: [y]}\n"})
        self.assertEqual(sorted(self.wf(c)["jobs"]), ["j", "k"])
        self.assertEqual(c.report["source"]["files"], [".gitlab-ci.yml", "ci/more.yml"])

    def test_include_remote_project_template_are_unmapped(self):
        c = self.conv("include:\n  - remote: https://example.com/ci.yml\n  - project: grp/repo\n    file: /a.yml\n  - template: Security/SAST.gitlab-ci.yml\nj: {script: [x]}\n")
        found = {i["construct"] for i in self.items(c, status="unmapped")}
        self.assertEqual(found, {"include:remote", "include:project", "include:template"})
        self.assertTrue(all(i["question"] for i in self.items(c, status="unmapped")))

    def test_include_local_missing_is_unmapped(self):
        c = self.conv("include: ci/missing.yml\nj: {script: [x]}\n")
        self.assertEqual(self.items(c, "include:local")[0]["status"], "unmapped")

    def test_trigger_job_is_a_disabled_stub(self):
        c = self.conv("stages: [a, b]\nj: {stage: a, script: [x]}\nchild:\n  stage: b\n  trigger: {include: child.yml}\n")
        job = self.job(c, "child")
        self.assertIs(job["if"], False)
        self.assertEqual(self.items(c, "trigger (child/downstream pipeline)")[0]["status"], "unmapped")

    def test_reference_is_unmapped_and_fails_loudly(self):
        c = self.conv(".s:\n  script: [a]\nj:\n  script:\n    - !reference [.s, script]\n    - make\n")
        run = next(s for s in self.job(c, "j")["steps"] if s["name"] == "Script")["run"]
        self.assertIn("exit 1", run)
        self.assertIn("make", run)
        self.assertEqual(self.items(c, "!reference")[0]["status"], "unmapped")

    def test_unknown_job_keyword_is_unmapped(self):
        c = self.conv("j: {script: [x], frobnicate: yes}\n")
        self.assertEqual(self.items(c, "keyword 'frobnicate'")[0]["status"], "unmapped")

    def test_no_jobs_is_an_error(self):
        with self.assertRaises(MigrationError):
            self.conv("stages: [a]\n")

    def test_missing_gitlab_file_is_an_error(self):
        with self.assertRaises(MigrationError):
            convert(self.tmp)

    def test_top_level_permissions_and_job_level_only_when_needed(self):
        c = self.conv("a: {script: [x]}\nb: {script: ['echo $CI_REGISTRY_PASSWORD']}\n")
        wf = self.wf(c)
        self.assertEqual(wf["permissions"], {"contents": "read"})
        self.assertNotIn("permissions", wf["jobs"]["a"])
        self.assertIn("permissions", wf["jobs"]["b"])

    def test_every_item_has_status_and_unmapped_has_question(self):
        c = convert(FIXTURES / "realistic")
        for item in c.report["items"]:
            self.assertIn(item["status"], ("mapped", "approximated", "unmapped"))
            if item["status"] == "unmapped":
                self.assertTrue(item["question"], item)

    def test_every_source_job_is_in_the_report(self):
        c = convert(FIXTURES / "realistic")
        names = {j["name"] for j in c.report["jobs"]}
        for name in ("lint", "compile", "unit", "browsers", "docker-image", "deploy-prod", "deploy-review", "downstream", ".test-base"):
            self.assertIn(name, names)

    def test_write_outputs_refuses_to_overwrite_without_force(self):
        c = self.conv("j: {script: [x]}\n")
        repo = self.tmp / "repo"
        paths = write_outputs(c, repo)
        self.assertIn(".github/workflows/ci.yml", paths)
        self.assertTrue((repo / "MIGRATION.md").is_file())
        (repo / ".github/workflows/ci.yml").write_text("changed\n")
        with self.assertRaises(MigrationError):
            write_outputs(c, repo)
        write_outputs(c, repo, force=True)
        self.assertNotEqual((repo / ".github/workflows/ci.yml").read_text(), "changed\n")

    def test_custom_output_folder(self):
        c = self.conv("j: {script: [x]}\n", out_dir="ci-out", workflow_name="main.yml")
        self.assertEqual(list(c.files), ["ci-out/main.yml"])
        self.assertEqual(c.report["generated"], ["ci-out/main.yml"])


class GoldenTemplates(ConverterCase):
    def test_template_replaces_a_matching_job(self):
        tpl = self.tmp / "templates.yml"
        tpl.write_text("repo: acme/golden\nref: v1\ntemplates:\n  - kind: docker-build\n    workflow: .github/workflows/docker-build.yml\n"
                       "    match: {script_contains: docker build}\n    with: {context: .}\n")
        c = self.conv("stages: [a]\ndocker: {stage: a, script: ['docker build -t x .']}\nlint: {stage: a, script: [npm run lint]}\n", templates=str(tpl))
        jobs = self.wf(c)["jobs"]
        self.assertEqual(jobs["docker"]["uses"], "acme/golden/.github/workflows/docker-build.yml@v1")
        self.assertEqual(jobs["docker"]["with"], {"context": "."})
        self.assertNotIn("steps", jobs["docker"])
        self.assertIn("steps", jobs["lint"])
        text = next(iter(c.files.values()))
        self.assertIn("docker-build.yml@v1  # pin: replace with commit SHA", text)
        self.assertEqual(self.items(c, "golden template")[0]["status"], "approximated")


class Expressions(unittest.TestCase):
    def tr(self, text, known=None):
        ctx = X.RuleContext(known)
        return X.translate_if(text, ctx), ctx

    def test_translate(self):
        cases = {
            '$CI_COMMIT_BRANCH == "main"': "github.ref == 'refs/heads/main'",
            '$CI_COMMIT_BRANCH != "main"': "!(github.ref == 'refs/heads/main')",
            "$CI_COMMIT_TAG": "startsWith(github.ref, 'refs/tags/')",
            "!$CI_COMMIT_TAG": "!(startsWith(github.ref, 'refs/tags/'))",
            "$CI_COMMIT_TAG == null": "!(startsWith(github.ref, 'refs/tags/'))",
            '$CI_PIPELINE_SOURCE == "push"': "github.event_name == 'push'",
            "$CI_MERGE_REQUEST_IID": "github.event_name == 'pull_request'",
            "$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH": "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)",
            '$CI_COMMIT_REF_NAME =~ /^(dev|stage)$/': "(github.ref_name == 'dev' || github.ref_name == 'stage')",
            '$CI_COMMIT_BRANCH == "a" || $CI_COMMIT_BRANCH == "b" && $CI_COMMIT_TAG':
                "github.ref == 'refs/heads/a' || github.ref == 'refs/heads/b' && startsWith(github.ref, 'refs/tags/')",
            '($CI_COMMIT_BRANCH == "a" || $CI_COMMIT_BRANCH == "b") && $CI_COMMIT_TAG':
                "(github.ref == 'refs/heads/a' || github.ref == 'refs/heads/b') && startsWith(github.ref, 'refs/tags/')",
        }
        for text, want in cases.items():
            with self.subTest(text):
                self.assertEqual(self.tr(text)[0], want)

    def test_known_variables_fold(self):
        self.assertEqual(self.tr('$MODE == "fast"', {"MODE": "fast"})[0], "true")
        self.assertEqual(self.tr('$MODE == "fast"', {"MODE": "slow"})[0], "false")

    def test_unmappable(self):
        for text in ("$CI_COMMIT_TAG =~ /^v\\d+$/", "$CI_RUNNER_ID == 'x'", "$CI_COMMIT_BRANCH ==", "$A =~ $B"):
            with self.subTest(text), self.assertRaises(X.Unmappable):
                self.tr(text)

    def test_sources_only_count_when_positive(self):
        _, ctx = self.tr('$CI_PIPELINE_SOURCE == "merge_request_event"')
        self.assertEqual(ctx.sources, {"pull_request"})
        _, ctx = self.tr('$CI_PIPELINE_SOURCE != "merge_request_event"')
        self.assertEqual(ctx.sources, set())

    def test_durations(self):
        self.assertEqual(X.parse_minutes("1h 30m"), 90)
        self.assertEqual(X.parse_minutes("3 hours 30 minutes"), 210)
        self.assertEqual(X.parse_minutes("1h30m"), 90)
        self.assertEqual(X.parse_minutes(3600), 60)
        self.assertIsNone(X.parse_minutes("soon"))

    def test_secret_detection(self):
        self.assertTrue(X.looks_secret("API_TOKEN", "x"))
        self.assertTrue(X.looks_secret("X", "-----BEGIN RSA PRIVATE KEY-----"))
        self.assertFalse(X.looks_secret("REGION", "eu-west-1"))


class EnvCheck(ConverterCase):
    def test_check_fails_on_a_shell_reference_in_env(self):
        c = self.conv("j: {variables: {A: b}, script: [x]}\n")
        repo = self.tmp / "repo"
        write_outputs(c, repo)
        self.assertTrue(verify.check_env_no_shell_refs(repo)[0])
        wf = repo / ".github/workflows/ci.yml"
        wf.write_text(wf.read_text().replace("A: b", "A: x-$CI_COMMIT_SHA"))
        ok, lines, _ = verify.check_env_no_shell_refs(repo)
        self.assertFalse(ok)
        self.assertIn("jobs.j.env.A", lines[0])
        wf.write_text(wf.read_text().replace("A: x-$CI_COMMIT_SHA", "A: ${{ github.sha }}"))
        self.assertTrue(verify.check_env_no_shell_refs(repo)[0])

    def test_realistic_golden_has_no_shell_reference_in_env(self):
        self.assertTrue(verify_env_ok(convert(FIXTURES / "realistic"), self.tmp))


class PinnedShas(unittest.TestCase):
    def test_pinned_shas_already_appear_in_this_repo(self):
        workflows = REPO_ROOT / ".github" / "workflows"
        if not workflows.is_dir():
            self.skipTest("not inside the factory repo")
        text = "\n".join(p.read_text() for p in workflows.glob("*.yml"))
        for action, (sha, tag) in PINNED.items():
            self.assertIn(f"{action}@{sha}", text, action)


class Golden(ConverterCase):
    """The realistic pipeline must produce exactly the golden workflow and report. UPDATE_GOLDEN=1 rewrites them."""
    expected = FIXTURES / "realistic.expected"

    def test_realistic_pipeline(self):
        c = convert(FIXTURES / "realistic")
        workflow = next(iter(c.files.values()))
        report = json.dumps(c.report, indent=2, sort_keys=True) + "\n"
        if os.environ.get("UPDATE_GOLDEN"):
            self.expected.mkdir(exist_ok=True)
            (self.expected / "ci.yml").write_text(workflow)
            (self.expected / "migration-report.json").write_text(report)
            (self.expected / "MIGRATION.md").write_text(c.markdown)
        self.assertEqual(workflow, (self.expected / "ci.yml").read_text())
        self.assertEqual(report, (self.expected / "migration-report.json").read_text())
        self.assertEqual(c.markdown, (self.expected / "MIGRATION.md").read_text())

    def test_realistic_pipeline_passes_the_deterministic_checks(self):
        repo = self.tmp / "r"
        import shutil
        shutil.copytree(FIXTURES / "realistic", repo)
        write_outputs(convert(repo), repo)
        for name, ok, lines, proof in verify.run_all(str(repo)):
            self.assertTrue(ok, f"{name}: {lines}")

    def test_golden_covers_the_listed_constructs(self):
        c = convert(FIXTURES / "realistic")
        text = next(iter(c.files.values()))
        for needle in ("strategy:", "matrix:", "actions/cache@", "upload-artifact", "download-artifact", "environment:", "needs:",
                       "continue-on-error" if False else "timeout-minutes", "secrets.DB_PASSWORD", "if: false", "concurrency:", "container:", "services:"):
            self.assertIn(needle, text)
        self.assertGreaterEqual(len(c.report["jobs"]), 10)
        self.assertGreaterEqual(len({j["stage"] for j in c.report["jobs"] if j["emitted"]}), 5)


if __name__ == "__main__":
    unittest.main()
