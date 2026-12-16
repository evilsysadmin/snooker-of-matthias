import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const adapter = readFileSync(new URL('../.github/workflows/staging-notify.yml', import.meta.url), 'utf8');

test('staging signal listens only to completed main source CI, not a timer', () => {
  const name = ci.match(/^name: (.+)$/m)?.[1];
  assert.ok(name);
  const triggers = adapter.split('\non:\n')[1]?.split('\npermissions:')[0];
  assert.equal(triggers, [
    '  workflow_run:',
    "    workflows: ['" + name + "']",
    '    types: [completed]',
    '    branches: [main]',
  ].join('\n'));
});

test('staging handoff stays a thin, read-only caller of the reviewed Infra workflow', () => {
  assert.match(adapter, /^permissions:\n  contents: read$/m);
  const jobs = adapter.split('\njobs:\n')[1];
  assert.match(jobs, /^  signal:\n    uses: evilsysadmin\/shadowops-infra\/\.github\/workflows\/game-staging-signal\.yml@[a-f0-9]{40}\n    secrets:\n      infra_actions_token: \$\{\{ secrets\.SHADOWOPS_INFRA_ACTIONS_TOKEN \}\}\s*$/);
  assert.doesNotMatch(adapter, /\bsecrets: inherit\b|actions\/checkout|download-artifact/);
});
