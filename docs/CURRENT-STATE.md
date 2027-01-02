# americawhat — current state

Single source of truth for what is live. Verified 2027-01-02. The live release is always the `release` field of
`https://americawhat.com/api/health`; it is the baseline for automatic content. Update the tables in place when something
changes, in the same PR as the code (a later docs-only commit would need another owner-approved baseline).

## Production (Cloudflare Workers, live since 2026-10-16 04:02 UTC)

| Item | Value |
|---|---|
| Source | `main`. Content 8416dbe (30 stories, run 53278294986) went live on 2027-01-02 without approval over baseline 5f610ee; the next owner-approved baseline is the release-verification maintenance that follows it (Web + Boss). Code is otherwise that of 2ef6a57 |
| Site | https://americawhat.com and https://www.americawhat.com → Worker `americawhat-web-production` (serving version: `npx wrangler deployments status --env production --config workers/web/wrangler.jsonc`); binding `DNDR_COLLECTOR` → `dndr-collector#ProducerApi` (`prd_americawhat_native`), cron `*/15 * * * *` (DNDR outbox recovery) |
| Boss | https://boss.americawhat.com → Worker `americawhat-boss-production` (secrets inherited, incl. `BOSS_CONTENT_SIGNING_KEY`), behind Cloudflare Access (team `dndrnet`, `hakan@dndr.net` only; AUD `6b54c079…a224fe`) |
| Versions before the 2027-01-02 maintenance release (rollback) | Web `511db5a9-0f29-4100-b13f-9d797a80cc6b` (content 8416dbe, 170 stories), Boss `73e5e0d5-526d-41bc-8600-833f3c6eecce` (5f610ee, signing key). Before that Web `b9b221ee-8bb6-45f2-8bbc-0fc329772bef` (content c51c647, 140 stories). Boss versions before `8007211d…` lack the signing key. Every run's summary lists its previous and new ids |
| Health | `/api/health`: status ok, environment production, `app_db`, `analytics_db`, `reaction_secret`, `schema_app`, `schema_analytics` all ok |
| D1 | `americawhat-app-production` `3097933b-4feb-4e50-bb59-760fd06a640e`, `americawhat-analytics-production` `1012183d-96cd-4d7f-8e93-ca247ca43589` (WNAM, migration 0001 each) |
| Analytics | 1,083 legacy events (Hostinger log S1, imported idempotently) + 937 native page views from cutover to 2027-01-02 (125 human views in the last 7 days) |
| Reactions | S1 baseline applied through Boss (1 import, 14 items, +19 votes); live votes are added on top |
| Content | 170 published stories and an empty review queue after the 2027-01-02 weekly review (commit 8416dbe: 30 approvals, 578 rejections; Boss shows the live counts); 125 approved OG images (frozen archive, 124 stories + default); stories approved later (aw-0136 onward) get their image from the pinned renderer at release (`gen-og.py --missing`); the RSS fetch keeps adding candidates three times a day |
| HTTPS | Cloudflare certificates on all three hostnames; `http://` → 301 `https://` |

Fixed after cutover (both live): Boss form POSTs were refused as
cross-origin because Boss sent `Referrer-Policy: no-referrer` (now
`same-origin`, PR #2); Boss Analytics froze at `/analytics?snapshot=N&p=1`
(now a live `/analytics` with Refresh; only paging pins a snapshot; IP VISITS
counts up to the shown ALL #; PR #3).

## DNS and e-mail

Zone `americawhat.com` on Cloudflare (nameservers `courtney` / `porter`
`.ns.cloudflare.com`). Apex, `www` and `boss` are Worker custom domains.
E-mail stays on **Hostinger**: MX `mx1/mx2.hostinger.com`, SPF, DMARC, three
`hostingermail-*._domainkey` CNAMEs, `autoconfig`/`autodiscover`, plus the Google
verification CNAME and `ftp` — all DNS-only and unchanged (checked with
`scripts/release/dns-compare.mjs`). Details: [DNS-READINESS.md](DNS-READINESS.md).

## CI/CD

Release check: after activation both deploy jobs wait, for at most 60 seconds,
until `/api/health` reports the exact release and then require that release and
the target environment; anything else restores the previous versions. Reason:
run 53278294986 (2027-01-02) rolled a good content release back because the
check ran about 1.5 s after activation, before Cloudflare had propagated it
([DEPLOYMENT.md](DEPLOYMENT.md#if-a-deployment-fails)).

Live since release 8a9cf35 (PR #12): the compact Boss workspace (grouped
fixed sidebar with counts and quick links; viewport-fitted Weekly review with a
batch bar, dense queue and one-screen editor, keys A/R/S and J/K; Published
story column with live URLs; Reactions search/sort; full Analytics).

| Feature | State |
|---|---|
| Boss redesign (PR #12) | **Live** — 8a9cf35 |
| Automatic Web-only deploy of signed Boss content (`production-content`) | **Live** since 2026-10-16 21:26 UTC: Environment `production-content` (branch `main` only, no reviewer, admin bypass off) with its own Web-only token (owner-created, expiring); Ed25519 proof key in production Boss only, `BOSS_CONTENT_PUBLIC_KEY` and `CF_CONTENT_DEPLOY_ENABLED=true` set. Used for aw-0141 (2026-10-16), 10 stories (2026-11-06) and 30 stories (2027-01-02). Any non-content commit since the live release (docs included) sends the next news to `production` review until a new baseline ([DEPLOYMENT.md](DEPLOYMENT.md#operating-automatic-content)) |
| DNDR forwarding (`prd_americawhat_native`) | **Live** since 2ef6a57 (2026-10-16 20:52 UTC). DNDR registry rows applied and read back (owner-approved); two-sided check: one visit, same `event_uid` and path in both systems, counted once, no other site changed. Outbox recovery cron `*/15`. Cutover gap: Open items 3 |

- `ci.yml`: tests and builds every push except `main` and every PR; no secrets.
- `deploy-cloudflare.yml`: on push to `main` (site/Worker paths) or manual;
  `CF_PRODUCTION_DEPLOY_ENABLED=true`; deploy job runs in the `production`
  Environment (required reviewer `hakandndr`, branch `main`, admin bypass off)
  with a per-Worker Editor token; schema gate before upload; smoke test and
  automatic rollback after activation. Both deploy jobs print the expiry date
  of their Cloudflare token (never the token) in the run summary.
- All GitHub-owned actions are pinned to commits of their Node.js 24 releases
  (2027-01-02); the project itself builds with Node.js 22.
- `rollback-cloudflare.yml`: manual, one Worker back to a version UUID.
- `fetch.yml`: RSS candidates at 02:00, 14:00, 20:00 UTC.
- `deploy.yml`: the retired Hostinger FTP deploy (refuses to run).
Details: [DEPLOYMENT.md](DEPLOYMENT.md).

## Staging

`americawhat-web-staging` (`754be640…`) and `americawhat-boss-staging`
(`17aa89e2…`) run release **ae09988** — older than production: they lack the
Boss POST and Analytics fixes. The staging Boss GitHub PAT expired 2026-11-14,
so staging Boss cannot commit until it gets a new one. Staging D1 `a3c9ff1f…` / `306b9ee6…`, staging
Access app, staging content repository `hakandndr/americawhat-staging-content`.

## Open items (owner unless noted)

| Priority | Item | When |
|---|---|---|
| 1 | **Credential expiry.** Production Boss GitHub PAT: created by 2026-10-16 for at most 90 days, so it ends **by 2027-01-14**; the exact date is on Boss → Health. Without it Boss can neither read the queue nor publish. Cloudflare CI tokens: stored 2026-10-16 (`production` 03:14, `staging` 03:16, `production-content` 21:16 UTC); each deploy run prints its token's date. Staging PAT: expired 2026-11-14. Steps: [PRODUCTION-PROVISIONING.md](PRODUCTION-PROVISIONING.md#rotation); keep the encrypted backup of `BOSS_CONTENT_SIGNING_KEY` | now |
| — | S2 reconciliation: **waived** by the owner 2026-10-15; reminder task disabled; S1 stays the last legacy import | closed |
| — | Staging sync to the production code: deferred to a separate session (approval needed) | deferred |
| 2 | Hostinger web retirement: the 30-day observation ended 2026-11-15. Retire the web files, delete the FTP secrets, revoke the old Hostinger Boss credential (e-mail stays) | separate owner approval |
| 3 | DNDR cutover gap: native rows stored 2026-10-16 04:03–20:46 UTC (30; forwarding live since 20:52) are not in DNDR. Fill only through an owner-approved DNDR history import keyed on `event_uid` (DNDR dates `recordPage` events on receipt, so no replay) | owner decision |
| 4 | Privacy page "~90 days" wording vs. manual-only retention; 3 real visitor rows / 2 votes in staging (delete or keep) | owner decision |

## Backups and rollback anchors

- Content signing key: the only copies are the production Boss secret and the owner's encrypted vault (no plaintext file kept).
- Hostinger baseline backup: `D:\PrivateBackups\AmericaWhat\2026-10-15-baseline\` (hash manifest inside).
- Final pre-cutover snapshots S1: `D:\PrivateBackups\AmericaWhat\2026-10-16-S1\`
  (`aw_panel_log.txt` SHA-256 `EA4894DB…F6084C`, `aw_votes.json` `55F0C0E0…0955AE`).
- Git tag `hostinger-final` → `36e1c9b` (last Hostinger-deployed `main`).
- Branch `backup/cloudflare-staging-2026-10-15` (release branch history; CI-only pushes).
- Hostinger web hosting was left untouched at cutover and can serve again until it is retired ([POST-CUTOVER.md](POST-CUTOVER.md#rollback-to-hostinger)).
