// Runs the real shell steps of the deploy jobs, from "serve the new version"
// to the rollback, with a stub wrangler and a local /api/health: a wrong or
// unhealthy release must fail and restore the previous versions.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { parse } from 'yaml';
import { tokenExpiry } from '../scripts/release/cf-release.mjs';

const wf = parse(fs.readFileSync('.github/workflows/deploy-cloudflare.yml', 'utf8'));
const OLD = 'c'.repeat(40), NEW = '8'.repeat(40);
const bash = process.platform === 'win32' ? ['C:/Program Files/Git/bin/bash.exe'].find((p) => fs.existsSync(p)) : 'bash';

/** Serves /api/health; `answer(n, deployed)` gives the n-th response after activation. */
async function release(jobName, { target, answer }) {
  const job = wf.jobs[jobName];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'americawhat-deploy-test-'));
  const log = path.join(dir, 'wrangler.log').replaceAll('\\', '/');
  let n = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, body = '', headers = {}) => { res.writeHead(code, { 'x-content-type-options': 'a', 'x-frame-options': 'a', 'referrer-policy': 'a', 'strict-transport-security': 'a', 'permissions-policy': 'a', ...headers }); res.end(body); };
    if (url.pathname === '/api/health') return send(200, JSON.stringify({ status: 'ok', environment: target, checks: {}, ...answer(n++) }));
    if (url.pathname === '/') return send(200, '<a href="/item/a/">a</a>', { 'content-type': 'text/html' });
    if (url.pathname === '/about') return send(301, '', { location: '/about/' });
    if (['/item/a/', '/rss.xml', '/sitemap-index.xml', '/robots.txt', '/og/default.png'].includes(url.pathname)) return send(200);
    if (url.pathname === '/analytics/vote.php') return send(req.method === 'POST' ? 403 : 405);
    if (url.pathname === '/analytics/log_df.php') return send(204);
    return send(404);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const shim = `const f=globalThis.fetch;globalThis.fetch=(u,o)=>f(String(u).replace('https://local.test','http://127.0.0.1:${server.address().port}'),o)`;
  // Shell functions stand in for the two programs that would reach Cloudflare.
  const stubs = `npx() { echo "$*" >> "${log}"; }\ncurl() { case "$*" in *redirect_url*) printf https://team.cloudflareaccess.com/x;; *http_code*) printf 302;; *) :;; esac; }\n`;
  const ids = { previous: { web: 'web-old', boss: 'boss-old' }, web_upload: { version: 'web-new' }, boss_upload: { version: 'boss-new' } };
  const fill = (text) => String(text)
    .replace(/\$\{\{ steps\.(\w+)\.outputs\.(\w+) \}\}/g, (_, s, o) => ids[s][o])
    .replace(/\$\{\{ steps\.(\w+)\.outcome \}\}/g, (_, s) => outcome[s] || 'skipped')
    .replaceAll('${{ needs.plan.outputs.target }}', target).replaceAll('${{ github.sha }}', NEW).replace(/\$\{\{ secrets\.\w+ \}\}/g, 'stub');
  const outcome = { previous: 'success' };
  let failed = false;
  const condition = (text) => {
    if (!text) return !failed;
    const js = text.replace(/^\$\{\{|\}\}$/g, '').replace(/steps\.(\w+)\.outcome/g, (_, s) => JSON.stringify(outcome[s] || 'skipped'))
      .replace(/failure\(\)/g, String(failed)).replace(/cancelled\(\)/g, 'false').replace(/always\(\)/g, 'true');
    assert.match(js, /^[\w\s"'=!&|()-]+$/);
    return Function(`return (${js})`)() && (/failure|cancelled|always/.test(text) || !failed);
  };
  try {
    for (const step of job.steps.slice(job.steps.findIndex((s) => s.id === 'web_deploy'))) {
      if (/expiry|schedules|record/i.test(step.name)) continue; // separate calls; never decide the release
      if (!condition(step.if)) continue;
      const env = Object.fromEntries(Object.entries({ ...step.env }).map(([k, v]) => [k, fill(v)]));
      const code = await new Promise((resolve) => {
        execFile(bash, ['-e', '-c', stubs + fill(step.run)], { env: {
          ...process.env, ENV_ARGS: '--env production', WEB_URL: 'https://local.test', BOSS_URL: 'https://boss.local.test', RELEASE_WAIT_MS: '2500',
          NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(shim)}`, ...env,
        } }, (error) => resolve(error ? error.code || 1 : 0));
      });
      if (step.id) outcome[step.id] = code ? 'failure' : 'success';
      if (code && !step['continue-on-error']) failed = true;
    }
    return { failed, deployed: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').map((l) => /versions deploy (\S+)@100%/.exec(l)?.[1]).filter(Boolean) : [] };
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('both deploy paths check the exact release and environment, after activation and before Boss', () => {
  for (const [name, environment] of [['deploy', '${{ needs.plan.outputs.target }}'], ['content_deploy', 'production']]) {
    const steps = wf.jobs[name].steps;
    const at = (f) => steps.findIndex(f);
    const smoke = at((s) => s.run === 'npm run smoke -- "$WEB_URL"');
    assert.deepEqual(steps[smoke].env, { EXPECTED_RELEASE: '${{ github.sha }}', EXPECTED_ENVIRONMENT: environment });
    assert.equal(steps[smoke]['continue-on-error'], undefined);
    assert.equal(steps[smoke].if, undefined);
    assert.ok(smoke > at((s) => s.id === 'web_deploy'));
    if (name === 'deploy') assert.ok(smoke < at((s) => s.id === 'boss_deploy'));
  }
});

test('deploy jobs: release check and rollback, executed', { skip: bash ? false : 'bash not found' }, async (t) => {
  const cases = [
    ['deploy', 'production', 'a release that arrives late', (n) => ({ release: n < 1 ? OLD : NEW }), false, ['web-new', 'boss-new']],
    ['deploy', 'staging', 'the same on staging', () => ({ release: NEW }), false, ['web-new', 'boss-new']],
    ['deploy', 'production', 'the previous release stays', () => ({ release: OLD }), true, ['web-new', 'web-old']],
    ['deploy', 'staging', 'staging serving another release', () => ({ release: OLD }), true, ['web-new', 'web-old']],
    ['deploy', 'production', 'the right release in the wrong environment', () => ({ release: NEW, environment: 'staging' }), true, ['web-new', 'web-old']],
    ['deploy', 'production', 'the right release but unhealthy', () => ({ release: NEW, status: 'degraded' }), true, ['web-new', 'web-old']],
    ['content_deploy', 'production', 'content: a release that arrives late', (n) => ({ release: n < 1 ? OLD : NEW }), false, ['web-new']],
    ['content_deploy', 'production', 'content: the previous release stays', () => ({ release: OLD }), true, ['web-new', 'web-old']],
  ];
  await Promise.all(cases.map(([job, target, name, answer, failed, deployed]) => t.test(`${job} (${target}): ${name}`, async () => {
    assert.deepEqual(await release(job, { target, answer }), { failed, deployed });
  })));
});

test('the token date step prints a date only, never the token, its id or a failure', async () => {
  const env = { CLOUDFLARE_API_TOKEN: 'secret-token-value', CLOUDFLARE_ACCOUNT_ID: 'acc' };
  const now = Date.parse('2027-01-02T00:00:00Z');
  const api = (result, { ok = true, account = false } = {}) => async (url) => {
    const mine = url.includes('/accounts/') === account;
    return new Response(JSON.stringify(mine ? { result: { id: 'token-id', ...result } } : { success: false }), { status: mine && ok ? 200 : 401 });
  };
  const line = (...a) => tokenExpiry('production', env, { now, fetchImpl: api(...a) });
  assert.equal(await line({ status: 'active', expires_on: '2027-04-01T00:00:00Z' }), 'Cloudflare CI token (production): active, expires 2027-04-01 (89 days)');
  assert.match(await line({ status: 'active', expires_on: '2027-01-14T00:00:00Z' }, { account: true }), /^::warning::.*expires 2027-01-14 \(12 days\)$/);
  assert.match(await line({ status: 'active' }), /no expiry date reported$/);
  assert.match(await line({}, { ok: false }), /could not be read$/);
  assert.match(await tokenExpiry('x', env, { fetchImpl: async () => { throw new Error('secret-token-value'); } }), /^Cloudflare CI token \(x\): expiry date could not be read$/);
  for (const l of [await line({ status: 'active' }), await line({ status: 'secret-token-value' })]) assert.doesNotMatch(l, /secret-token-value|token-id/);
  // Credentials still appear only after the content gate has passed.
  const steps = wf.jobs.content_deploy.steps;
  const step = steps.find((s) => s.run?.includes('token-expiry'));
  assert.match(step.if, /steps\.previous\.outcome == 'success'/);
  assert.equal(step['continue-on-error'], true);
});
