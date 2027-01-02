import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { waitForRelease, WAIT } from '../scripts/release/wait-release.mjs';

const OLD = 'c'.repeat(40), NEW = '8'.repeat(40);
const health = (release, { status = 'ok', code = 200 } = {}) => new Response(JSON.stringify({ status, environment: 'production', release }), { status: code });

// A fake clock: sleeping only advances time, so the bounds are exact.
function run(answers, options = {}) {
  let t = 0, i = 0;
  const sleeps = [];
  const fetchImpl = async () => { const a = answers[Math.min(i++, answers.length - 1)]; if (a instanceof Error) throw a; return a(); };
  return waitForRelease('https://example.test', NEW, { fetchImpl, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; }, ...options })
    .then((r) => ({ ...r, sleeps, elapsed: t }));
}

test('a release that is already serving is confirmed by consecutive responses', async () => {
  const r = await run([() => health(NEW)]);
  assert.equal(r.ok, true);
  assert.equal(r.attempts, WAIT.confirmations);
});

test('the previous release during propagation is waited out with a growing, capped delay', async () => {
  const r = await run([...Array(5).fill(() => health(OLD)), () => health(NEW)]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.sleeps.slice(0, 5), [1000, 2000, 4000, 5000, 5000]);
});

test('a location that flips back to the previous release restarts the confirmation', async () => {
  const r = await run([() => health(NEW), () => health(NEW), () => health(OLD), () => health(NEW)]);
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 6);
});

test('a release that never arrives fails inside the time limit', async () => {
  const r = await run([() => health(OLD)]);
  assert.equal(r.ok, false);
  assert.equal(r.last, OLD);
  assert.ok(r.elapsed < WAIT.timeoutMs);
});

test('the expected release answering unhealthy fails at once, so the rollback is not delayed', async () => {
  for (const bad of [{ status: 'degraded' }, { status: 'degraded', code: 503 }]) {
    const r = await run([() => health(NEW, bad)]);
    assert.equal(r.ok, false);
    assert.equal(r.attempts, 1);
  }
});

test('network errors and non-JSON answers are retried but never count as success', async () => {
  assert.equal((await run([new Error('reset'), () => new Response('<html>'), () => health(NEW)])).ok, true);
  assert.equal((await run([new Error('reset')])).ok, false);
});

test('smoke.mjs: a late release passes the release check; an unhealthy one still exits 1', async () => {
  const smoke = async (answers) => {
    let n = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/api/health') { const [release, status] = answers(n++); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ status, environment: 'production', release, checks: {} })); } else { res.statusCode = 404; res.end(); }
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const shim = `const f=globalThis.fetch;globalThis.fetch=(u,o)=>f(String(u).replace('https://local.test','http://127.0.0.1:${server.address().port}'),o)`;
    try {
      return await new Promise((resolve) => {
        execFile(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(shim)}`, 'scripts/release/smoke.mjs', 'https://local.test'],
          { env: { ...process.env, EXPECTED_RELEASE: NEW } }, (error, stdout) => resolve({ code: error ? error.code : 0, stdout }));
      });
    } finally { server.close(); }
  };
  const late = await smoke((n) => [n < 1 ? OLD : NEW, 'ok']);
  assert.match(late.stdout, /PASS +expected production release is serving/);
  const broken = await smoke(() => [NEW, 'degraded']);
  assert.equal(broken.code, 1);
  assert.match(broken.stdout, /release is NOT confirmed after 1 /);
  assert.match(broken.stdout, /FAIL .* health ok/);
});
