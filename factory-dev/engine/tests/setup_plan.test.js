'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const p = require(path.join(__dirname, '..', 'actions', 'setup', 'plan.js'));
const labelsJson = require(path.join(__dirname, '..', 'labels.json'));

test('desiredLabels: every label in labels.json with its group color', () => {
  const all = p.desiredLabels(labelsJson);
  const byName = Object.fromEntries(all.map((l) => [l.name, l]));
  assert.strictEqual(byName['stage:building'].color, labelsJson.stage.color);
  assert.strictEqual(byName['type:bug'].description, labelsJson.type.values.bug);
  assert.ok(byName['source:sensor']);
  assert.strictEqual(byName['stage:needs-human'].color, labelsJson.overlay.color, 'overlay keys are full names');
  assert.strictEqual(byName['no-test-proof-ok'].color, labelsJson.override.color, 'override labels a person sets are created too');
  assert.ok(byName['no-repro-ok']);
  assert.strictEqual(new Set(all.map((l) => l.name)).size, all.length);
});

test('planLabels: creates only the missing ones, ignoring case', () => {
  const all = p.desiredLabels(labelsJson).map((l) => l.name);
  const none = p.planLabels(labelsJson, []);
  assert.strictEqual(none.create.length, all.length);
  assert.strictEqual(none.present, 0);
  const some = p.planLabels(labelsJson, ['Stage:Building', 'type:bug', 'app:shop', 'bug']);
  assert.strictEqual(some.present, 2);
  assert.ok(!some.create.some((l) => l.name === 'stage:building'));
  assert.strictEqual(some.create.length, all.length - 2);
  assert.strictEqual(p.planLabels(labelsJson, all).create.length, 0);
});

test('planSecrets: one-of model access is required; the identity secrets (App, client token) are optional and never block', () => {
  const none = p.planSecrets({});
  const st = (id) => none.find((i) => i.id === id).status;
  assert.deepStrictEqual(none.map((i) => i.id), ['secret-model', 'secret-optional']);
  assert.strictEqual(st('secret-model'), 'missing');
  assert.strictEqual(st('secret-optional'), 'ok');
  const unset = none.find((i) => i.id === 'secret-optional').detail;
  for (const name of ['FACTORY_APP_ID', 'FACTORY_APP_PRIVATE_KEY', 'FACTORY_CLIENT_TOKEN']) assert.ok(unset.includes(name), name);

  const ok = p.planSecrets({ FACTORY_AWS_ROLE_ARN: true, FACTORY_SLACK_WEBHOOK: false });
  assert.ok(ok.every((i) => i.status === 'ok'));
  assert.match(ok.find((i) => i.id === 'secret-model').detail, /FACTORY_AWS_ROLE_ARN/);
  assert.match(ok.find((i) => i.id === 'secret-optional').detail, /FACTORY_SLACK_WEBHOOK/);
});

test('planSecrets: reports names only', () => {
  assert.ok(!JSON.stringify(p.planSecrets({ FACTORY_APP_ID: 'super-secret-value' })).includes('super-secret-value'));
});

test('guessStack: node, python, java, go and the fallbacks', () => {
  assert.deepStrictEqual(p.guessStack({ files: ['package.json', 'package-lock.json'], scripts: { test: 'jest', lint: 'eslint .' } }), { stack: 'node', build: 'npm ci', test: 'npm test', lint: 'npm run lint' });
  assert.strictEqual(p.guessStack({ files: ['package.json'], scripts: { test: 'echo "Error: no test specified" && exit 1' } }).test, '', 'the npm placeholder is no test');
  assert.strictEqual(p.guessStack({ files: ['package.json'] }).build, 'npm install');
  assert.deepStrictEqual(p.guessStack({ files: ['requirements.txt', 'tests'] }), { stack: 'python', build: 'pip install -r requirements.txt', test: 'python -m pytest', lint: '' });
  assert.strictEqual(p.guessStack({ files: ['pyproject.toml'] }).test, '');
  assert.strictEqual(p.guessStack({ files: ['pom.xml'] }).test, 'mvn -B test');
  assert.strictEqual(p.guessStack({ files: ['build.gradle.kts'] }).stack, 'java');
  assert.strictEqual(p.guessStack({ files: ['go.mod'] }).test, 'go test ./...');
  assert.strictEqual(p.guessStack({ files: ['Gemfile', 'spec'] }).test, 'bundle exec rspec');
  assert.strictEqual(p.guessStack({ files: ['App.csproj'] }).stack, 'dotnet');
  assert.deepStrictEqual(p.guessStack({ language: 'Kotlin', files: ['README.md'] }), { stack: 'kotlin', build: '', test: '', lint: '' });
  assert.deepStrictEqual(p.guessStack({}), { stack: '', build: '', test: '', lint: '' });
});

test('appName: fits the schema pattern', () => {
  for (const [input, want] of [['Web_App', 'web-app'], ['shop', 'shop'], ['123-api', 'app-123-api'], ['.github', 'github'], ['--', 'app']]) {
    const got = p.appName(input);
    assert.strictEqual(got, want, input);
    assert.match(got, /^[a-z][a-z0-9-]*$/);
  }
});

test('draftFactoryYml: apps from repos, quoted commands, unique names, shadow mode', () => {
  const yml = p.draftFactoryYml({
    engineRef: 'v1',
    repos: [
      { name: 'acme/web', stack: { stack: 'node', build: 'npm ci', test: 'npm test', lint: '' } },
      { name: 'acme/api', stack: { stack: 'python', build: '', test: '', lint: '' } },
      { name: 'other/web', stack: {} },
    ],
  });
  assert.match(yml, /^version: 1$/m);
  assert.match(yml, /ref: "v1"/);
  assert.match(yml, /- name: web\n/);
  assert.match(yml, /- name: web-2\n/);
  assert.match(yml, /- name: acme\/web\n\s+stack: "node"\n\s+build: "npm ci"\n\s+test: "npm test"/);
  assert.match(yml, /mode: shadow/);
  assert.match(yml, /No test command found/);
  assert.ok(!/lint:/.test(yml.split('acme/api')[0].split('acme/web')[1] || ''), 'empty commands are left out');
});

test('draftFactoryYml: a command with a colon stays one quoted string', () => {
  const yml = p.draftFactoryYml({ repos: [{ name: 'acme/x', stack: { stack: 'node', test: 'echo a: b' } }] });
  assert.match(yml, /test: "echo a: b"/);
});

test('pickRepos: skips archived, the factory, the engine and template repos, and caps the list', () => {
  const repos = [
    { full_name: 'acme/factory' }, { full_name: 'acme/old', archived: true }, { full_name: 'acme/factory-engine' },
    { full_name: 'acme/factory-template' }, { full_name: 'acme/.github' }, { full_name: 'acme/web' }, { full_name: 'acme/api' },
  ];
  assert.deepStrictEqual(p.pickRepos(repos, 'acme/factory').map((r) => r.full_name), ['acme/web', 'acme/api']);
  assert.strictEqual(p.pickRepos(repos, 'acme/factory', 1).length, 1);
  assert.deepStrictEqual(p.pickRepos([], 'acme/factory'), []);
});

test('codeownersCoversSpecs and placeholder', () => {
  assert.ok(p.codeownersCoversSpecs('# c\n/specs/ @acme/approvers\n'));
  assert.ok(p.codeownersCoversSpecs('specs/** @acme/approvers'));
  assert.ok(p.codeownersCoversSpecs('* @acme/all'));
  assert.ok(!p.codeownersCoversSpecs('/docs/ @acme/docs\n/specs/\n'), 'a pattern with no owner owns nothing');
  assert.ok(!p.codeownersCoversSpecs('# /specs/ @acme/a'));
  assert.ok(!p.codeownersCoversSpecs(''));
  assert.ok(p.codeownersHasPlaceholder('/specs/ @OWNER/spec-approvers'));
  assert.ok(!p.codeownersHasPlaceholder('/specs/ @acme/spec-approvers'));
});

test('rulesetBody: code-owner review on the default branch, no bypass', () => {
  const b = p.rulesetBody();
  assert.strictEqual(b.name, p.RULESET_NAME);
  assert.deepStrictEqual(b.conditions.ref_name.include, ['~DEFAULT_BRANCH']);
  assert.strictEqual(b.rules[0].type, 'pull_request');
  assert.strictEqual(b.rules[0].parameters.require_code_owner_review, true);
  assert.deepStrictEqual(b.bypass_actors, []);
});

test('buildReport and renderSummary: counts, done flag, table with escaped cells', () => {
  const items = [
    { id: 'a', title: 'Labels', status: 'ok', detail: '27 present', fix: '' },
    { id: 'b', title: 'Pages', status: 'warn', detail: 'a | b\nc', fix: 'Do it', url: 'https://x' },
    { id: 'c', title: 'Secrets', status: 'missing', detail: '', fix: 'Add it' },
  ];
  const r = p.buildReport({ mode: 'check', repo: 'acme/factory', items, now: '2026-12-07T00:00:00Z', runUrl: 'u' });
  assert.deepStrictEqual(r.counts, { ok: 1, changed: 0, missing: 1, warn: 1, failed: 0 });
  assert.strictEqual(r.done, false);
  assert.strictEqual(r.version, 1);
  assert.strictEqual(r.items[1].url, 'https://x');
  assert.ok(!('url' in r.items[0]));
  const md = p.renderSummary(r);
  assert.match(md, /\| Item \| Status \| Detail \| How to fix \|/);
  assert.match(md, /\| Pages \| warn \| a \\\| b c \| Do it \|/);
  assert.match(md, /nothing was changed/);
  assert.strictEqual(p.buildReport({ mode: 'apply', repo: 'a/b', items: [items[0]], now: 'n' }).done, true);
});

test('planDashboardDomain: warns on a github.io address, ok on a custom domain, nothing when unknown', () => {
  const warn = p.planDashboardDomain('https://Acme.github.io/factory/');
  assert.strictEqual(warn.id, 'dashboard-domain');
  assert.strictEqual(warn.status, 'warn');
  assert.match(warn.detail, /acme\.github\.io/);
  assert.match(warn.fix, /Recommended, not required/);
  assert.strictEqual(p.planDashboardDomain('https://evilgithub.io/x').status, 'ok');
  assert.strictEqual(p.planDashboardDomain('https://factory.acme.com/').status, 'ok');
  assert.strictEqual(p.planDashboardDomain(''), null);
  assert.strictEqual(p.planDashboardDomain('not a url'), null);
});
