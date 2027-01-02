# Production deploys to Cloudflare

`.github/workflows/deploy-production.yml` can deploy production to Cloudflare. It
is off. Vercel deploys production until the cutover below.

## The switch

The deploy runs only when the GitHub **repository** variable
`PRODUCTION_DEPLOY_HOST` is `cloudflare`. Without it, GitHub skips the job on every
push to `main`: no runner starts and no secret is read. `scripts/cloudflare-build.ts`
checks the same variable before it touches Convex or Stripe.

A variable set only on the `production` environment does not count, because GitHub
decides whether to skip a job before it opens the environment.

The switch does not stop Vercel. Convex deploys stay with one host because only one
host has a working production deploy key; see the cutover steps.

## What one deploy does

1. Checks that every setting and Worker secret exists and that the Cloudflare token
   works. The settings are the `Production` environment's secrets on GitHub, and each
   step gets only the ones it names.
2. Starts `convex deploy`, which runs `bun run build:cloudflare`:
   1. Sets `SITE_URL` and `REGISTRATION_MODE=live` on Convex, checks its keys, and
      creates or updates the live Stripe webhook. `scripts/registration-backend.ts`
      holds these rules, and the Vercel build uses the same file.
   2. Builds the Worker and uploads source maps to Sentry. A failed upload is logged
      and does not stop the deploy. The maps are deleted either way, so they are
      never published.
   3. Copies recently replaced browser files from the live site into the build. See
      [Tabs that were open before a deploy](#tabs-that-were-open-before-a-deploy).
   4. Packages the Worker without uploading it, to catch a bad bundle early.
3. Pushes the Convex functions and schema, only if step 2 succeeded.
4. Deploys the Worker `taylored-instruction`.

Deploys run one at a time. The logs are public. GitHub hides the value of
every secret in them, and the scripts never print one.

## Tabs that were open before a deploy

Cloudflare serves only the newest deploy's files, but an open tab still asks for the
ones its page was built with. `scripts/keep-open-tabs.ts` adds the older files to each
new build, so those tabs keep working. It reads `/_next/static/kept-files.json` on the
live site, downloads what that build has and the new one lacks, and drops a file seven
days after it was replaced.

- It needs no extra service. Cloudflare does not charge for stored files, and allows
  100,000 per deploy. A deploy replaces between about 75 and 200.
- It never stops a deploy. If the live site does not answer, the run shows the warning
  "Open tabs may break" and older tabs may need a reload.
- A rollback in the Cloudflare dashboard brings back that version's files only. Tabs
  opened on the version you left may need a reload.
- On the next link, a tab from before the deploy usually loads the whole page, which
  moves it to the new build. vinext does this because page data differs between builds.
- A deploy takes a few seconds to reach every Cloudflare location. A page opened in
  those seconds can miss a new file and need a reload. `worker/index.ts` marks the
  missing file `no-store`, so the reload works.

## If a deploy fails

| Failed at | What is live | What to do |
| --- | --- | --- |
| Settings check | Old site, old Convex functions. Nothing changed. | Add what it names in Infisical (settings in `/ci`, Worker secrets in `/next`), wait for the sync, then re-run the job. |
| Stripe and Convex setup, or build | Old site, old Convex functions. `SITE_URL`, the mode and the webhook's event list may already be updated, as on Vercel. | Fix and push. |
| Convex push | Old site, old Convex functions | Fix and push. |
| Worker deploy | **Old site on new Convex functions** | Re-run the job. It is safe to repeat. If it keeps failing, revert the commit on `main`. |

The last case is why a Convex change must keep working with the site version before
it: add first, and remove in a later deploy. The same gap exists on every deploy
between the two steps, and on Vercel today.

To undo a deploy that finished but is bad:

- **Site only:** Cloudflare dashboard, Workers & Pages, `taylored-instruction`,
  Deployments, then roll back to the previous version. This takes effect at once and
  leaves Convex alone.
- **Site and Convex:** revert the commit on `main`. The deploy then ships both.
  Convex refuses a schema that existing data does not fit, and a revert does not
  undo data changes.

Do not re-run the job of an older commit. It would deploy that commit's site and
Convex functions over newer ones.

## Where the secrets live

In the Infisical project "Taylored Instruction", environment `prod`. Infisical is the
source, and two syncs copy from it. Change a value there, never in GitHub or
Cloudflare, or the next sync overwrites it.

| Folder | Holds | Copied to |
| --- | --- | --- |
| `/ci` | `CLOUDFLARE_API_TOKEN`, `CONVEX_DEPLOY_KEY`, `NEXT_PUBLIC_BASE_URL`, `NEXT_PUBLIC_POSTHOG_HOST`, `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` | Secrets of the `Production` environment on GitHub, for this workflow |
| `/next` | The names in `secrets.required` in `wrangler.jsonc` | Secrets of the Worker `taylored-instruction` |
| `/shared` | `RESEND_API_KEY`, `FROM_EMAIL` | Nowhere. `/next` and `/convex` refer to it. |

The two Convex URLs come from `convex deploy`.

## Set up before the cutover

None of this deploys anything.

1. **GitHub environment.** In Settings, Environments, `Production` must accept
   deployments only from the branch `main`. The repository is public and this
   environment holds every deploy secret, so do this before the sync exists.
2. **Convex key.** In the Convex dashboard, open the production deployment's settings
   and generate a deploy key named `github-actions`. It must start with `prod:` and
   needs `deployment:deploy`, `deployment:env:view` and `deployment:env:write`. Save it
   as `CONVEX_DEPLOY_KEY` in `prod` `/ci`. From here until step 2 of
   the cutover two hosts hold a key, so leave the switch off.
3. **Cloudflare token.** `CLOUDFLARE_API_TOKEN`, in the same folder, needs Workers
   Scripts Edit, Workers KV Storage Edit and Account Settings Read on Taylor Labs, and
   no zone access.
4. **GitHub sync.** In Infisical, add a GitHub sync from `prod` `/ci`:

   | Field | Value |
   | --- | --- |
   | Include secrets from all subfolders | Off |
   | Secret type | Actions |
   | Scope | Repository Environment |
   | Repository and environment | `taylor-labs-co/taylored-instruction`, `Production` |
   | Key schema | None, so the names stay the same |
   | Auto-sync | On |

   Do not choose the scope Repository or Organization. Workflows outside the
   `Production` environment could then read the keys. Afterwards, all 10 names must be
   listed under the environment's secrets on GitHub, and none under the repository's.
5. **Worker secrets.** In Infisical, add a Cloudflare Workers sync from `prod` `/next`
   to the Worker `taylored-instruction`, with the
   variable type Secret and **Prevent secret deletion** on. Deploys keep these values. The settings check stops a deploy
   while any required one is missing.
6. **Zone settings.** These start to apply once a DNS record is proxied. On
   `tayloredinstruction.com`, turn **Always Use HTTPS** on, because Vercel redirects
   `http://` today and the Worker does not. Turn **Email Address Obfuscation** and
   **Rocket Loader** off, because they rewrite the page before React reads it. Turn
   **Bot Fight Mode** and **Browser Integrity Check** off, because they can block agents
   on `/api/mcp` and Revnu's calls.

The first deploy creates the KV namespace. The workflow never changes domains.

## Routes

The domains reach the Worker through routes that are set in Cloudflare, not in
`wrangler.jsonc`. A deploy leaves them alone while the file lists no routes, also when
`workers_dev` changes. Do not add `routes` to the file: each deploy would then replace
the Worker's whole list, and the deploy token would need Workers Routes Edit on the zone.

With a route, a Worker's request to its own hostname normally skips the Worker and goes
to the DNS record's address, which is Vercel. `global_fetch_strictly_public` in
`wrangler.jsonc` sends it back through the Worker instead. The blog's 404 page depends on
it, so keep that flag. It has no effect in local workerd.

## The workers.dev address

`workers_dev` in the `production` part of `wrangler.jsonc` decides whether the Worker
also answers on `workers.dev`. Every deploy applies it, so a change in the Cloudflare
dashboard lasts only until the next one. It must stay in the file: without it,
production inherits `true` from the preview Worker.

It is `false`. The cutover turned it on only for the check in step 6. A test fails if it
is on while the Worker's entry is not `worker/index.ts`, which keeps signed-in responses
out of caches.

## Cutover

The nameservers moved to Cloudflare on December 31, 2026. Until 01:25 UTC on January 2,
2027, some visitors still get their DNS from Vercel and reach Vercel's copy of the site.
That copy works, because both hosts use the same Convex backend. It only stays safe while
Convex does not change, so until then merge nothing after step 3 except the PR in step 9.

1. Stop merging to `main`. Wait for Vercel's last production deployment to finish.
2. **Take Convex away from Vercel.** In Convex, check that the production deployment
   has two deploy keys: `github-actions` and Vercel's. In Vercel, delete
   `CONVEX_DEPLOY_KEY` for the Production environment only; Preview has its own. Then
   delete Vercel's key in Convex. This is what guarantees a single deployer: any
   production build on Vercel now fails before it changes Convex or Stripe. The live
   Vercel site keeps working.
3. Merge the PR with these two changes. The switch is still off, so merging deploys
   nothing.
   - In `vercel.json`, `"git": { "deploymentEnabled": { "main": false } }`. Vercel then
     ignores `main` and keeps building PR previews. Vercel does not document whether
     this covers the commit that adds it, which is why step 2 comes first. If Vercel
     tries to build that commit, the build fails and the live site stays as it is.
   - In `wrangler.jsonc`, the production `workers_dev` set to `true`.
4. Set the repository variable `PRODUCTION_DEPLOY_HOST` to `cloudflare`.
5. In Actions, run "Deploy production to Cloudflare" on `main`.
6. Check `https://taylored-instruction.taylor-labs.workers.dev` signed out: pages,
   `/classes`, the blog and a share image. It uses the production backend, so do not
   place test orders.
7. Move the domains to the Worker with Worker routes, one at a time: `shop`, then
   `www`, then the apex. The first two only redirect, so they prove the steps before the
   site itself moves. The Cloudflare Migration Captain does this. For each one:
   1. Add the route `<host>/*` to the Worker while the DNS record is still DNS-only. It
      has no effect yet.
   2. Switch that same record to proxied. New lookups reach the Worker, and visitors
      with the old answer still reach Vercel. The name always resolves.
   3. Check it over HTTPS before moving the next one.

   Before the apex, also add the route `tayloredinstruction.com/_next/static/immutable/*`
   with **no Worker**. Only Vercel's build uses that path. The route keeps sending it to
   Vercel, so a tab opened before the switch can still load its scripts. Without it, the
   next click in such a tab can show a blank page until the visitor reloads. Note one
   script address from that path first, and check that it still loads after the switch.

   Leave the record values as they are and all three domains on the Vercel project. Going
   back needs both.
8. On the real domain, check sign-in by email code and Google, open a checkout, and
   confirm in Stripe that the live webhook still delivers and that there is only one.
9. Merge a PR that sets `workers_dev` back to `false`. Its deploy closes the second
   address.
10. Start merging again, but not before 01:25 UTC on January 2, 2027. From the first merge that changes the site or Convex, the quick
    way back below is no longer safe.
11. About a week later, when tabs opened before the switch no longer matter, delete the
    route with no Worker. Keep the Vercel project until then, because it serves those
    files.

## Going back to Vercel

**Before step 4.** Nothing has moved. Generate a new Convex production key, save it in
Vercel's Production environment, and revert the PR if it was merged.

**Quick, site only.** Switch the DNS record back to DNS-only, then delete its route, for
the apex first. The record still points at Vercel, whose last production deployment is
still there. Convex stays with GitHub Actions, so stop merging to `main` until this is
settled: a merge would update Convex but not the Vercel site. Use this only until step
10. After that, Vercel's copy is older than the Convex functions and may not work with
them.

**Full.** Hand Convex back in the reverse order, so two hosts never hold a key:

1. Stop merging. Delete `PRODUCTION_DEPLOY_HOST` and wait for any running deploy.
2. Remove the key from GitHub's side, in this order:
   1. Delete `CONVEX_DEPLOY_KEY` from `prod` `/ci` in Infisical. If it is deleted only
      on GitHub, the next sync puts it back.
   2. Delete it from the `Production` environment's secrets on GitHub if it is still
      there. A sync with **Prevent secret deletion** on never removes it.
   3. Delete the key `github-actions` in the Convex dashboard. This is what makes any
      leftover copy useless.
3. Generate a new Convex production key and save it in Vercel's Production
   environment.
4. Remove the `vercel.json` change, and set `workers_dev` to `false` if it is still on.
   That merge makes Vercel deploy production. Wait for it to finish.
5. Put the domains back on Vercel as in the quick way. If `workers.dev` was on, turn it
   off in the Cloudflare dashboard too, because no deploy will do it now. Then start
   merging again.

## Who can reach the deploy secrets

- GitHub gives them only to a job in the `Production` environment. That environment
  accepts only `main`, so a pull request run cannot open it, even one that edits the
  workflow.
- Only this workflow names the environment. A test fails if another one does.
- Each secret is passed only to the steps that need it, and actions are pinned to
  commits. Installing packages gets none. A test fails if a step is given another one.
- GitHub never shows a stored value again, but a repository admin can change the
  environment's branch limit, so keep that list short too.
- Every person and machine identity that can read `prod` `/ci` in Infisical has the
  deploy keys. The site's other secrets are in the same project, so access to the whole
  project includes them.
- Anyone who can merge to `main` can change what runs here, as with Vercel today.

## Branch previews

Previews stay on Vercel, and their webhook cleanup is unchanged. The cleanup workflow
itself needs only Stripe and GitHub, so it keeps working wherever previews are built.
If previews move to Cloudflare, the new preview build must:

- Run `prepareRegistrationBackend` with `target: "preview"`, the preview's own URL and
  the exact Git branch. Today `scripts/vercel-build.ts` reads those from
  `VERCEL_BRANCH_URL` and `VERCEL_GIT_COMMIT_REF`. Cleanup matches PRs by that branch,
  so a commit hash or the name `HEAD` would leave webhooks behind.
- Run inside `convex deploy` with the **preview** deploy key, kept in a separate GitHub
  environment. The key in `production` must stay limited to `main`.
- Run only for branches in this repository. Forks get no secrets.
- Use its own Worker name or alias per branch, and delete it when the PR closes.
