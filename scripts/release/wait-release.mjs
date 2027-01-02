// Bounded wait for a just-activated Worker version.
//
// `wrangler versions deploy` returns when Cloudflare has stored the
// deployment, not when every location serves it: that takes up to a few
// seconds (https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/).
// Checking once, right after activation, can read the previous version and
// roll back a good release. This waits for the expected release and nothing
// else: it never turns a failure into a pass. After the deadline, or when the
// expected release itself is unhealthy, it returns false and the strict smoke
// checks that follow decide.

export const WAIT = Object.freeze({ timeoutMs: 60_000, requestTimeoutMs: 10_000, firstDelayMs: 1_000, maxDelayMs: 5_000, confirmations: 3 });

/**
 * Polls `${base}/api/health` until `expected` is served by `confirmations`
 * consecutive responses. Returns { ok, attempts, last }.
 */
export async function waitForRelease(base, expected, {
  fetchImpl = fetch, sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }), now = Date.now, log = () => {}, ...options
} = {}) {
  const { timeoutMs, requestTimeoutMs, firstDelayMs, maxDelayMs, confirmations } = { ...WAIT, ...options };
  const deadline = now() + timeoutMs;
  let delay = firstDelayMs;
  let seen = 0;
  let last = '';
  for (let attempts = 1; ; attempts++) {
    let wait = delay;
    try {
      const res = await fetchImpl(`${base}/api/health`, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(requestTimeoutMs) });
      const health = await res.json();
      last = String(health.release || `HTTP ${res.status} without a release`);
      if (health.release === expected) {
        // The right version is serving but broken: waiting only delays the rollback.
        if (res.status !== 200 || health.status !== 'ok') return { ok: false, attempts, last: `${last} unhealthy` };
        seen += 1;
        if (seen >= confirmations) return { ok: true, attempts, last };
        wait = firstDelayMs;
      } else seen = 0;
    } catch (error) {
      seen = 0;
      last = error instanceof Error ? error.message : String(error);
    }
    if (!seen) {
      log(`waiting for ${expected.slice(0, 12)}: attempt ${attempts} saw ${last.slice(0, 80)}`);
      delay = Math.min(delay * 2, maxDelayMs);
    }
    if (now() + wait >= deadline) return { ok: false, attempts, last };
    await sleep(wait);
  }
}
