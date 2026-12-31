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

1. Signs in to Infisical with GitHub's identity token (OIDC) and reads `/build` and
   `/ci` in `prod`. `scripts/infisical-secrets.ts` hides every value in the logs, and
   each later step gets only the ones it names.
2. Checks that every setting and Worker secret exists and that the Cloudflare token
   works.
3. Starts `convex deploy`, which runs `bun run build:cloudflare`:
   1. Sets `SITE_URL` and `REGISTRATION_MODE=live` on Convex, checks its keys, and
      creates or updates the live Stripe webhook. `scripts/registration-backend.ts`
      holds these rules, and the Vercel build uses the same file.
   2. Builds the Worker and uploads source maps to Sentry. A failed upload is logged
      and does not stop the deploy. The maps are deleted either way, so they are
      never published.
   3. Packages the Worker without uploading it, to catch a bad bundle early.
4. Pushes the Convex functions and schema, only if step 3 succeeded.
5. Deploys the Worker `taylored-instruction`.

Deploys run one at a time. The logs are public; the scripts never print secret values.

## If a deploy fails

| Failed at | What is live | What to do |
| --- | --- | --- |
| Infisical | Old site, old Convex functions. Nothing changed. | Re-run the job. On a 403, compare the identity with step 4 of the setup. |
| Settings, checks or build | Old site, old Convex functions. `SITE_URL`, the mode and the webhook's event list may already be updated, as on Vercel. | Fix and push. |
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

In two Infisical projects, environment `prod`. "Taylored Instruction Deploy" holds only
what this workflow reads:

| Folder | Holds |
| --- | --- |
| `/build` | `NEXT_PUBLIC_BASE_URL`, `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` (optional), `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` |
| `/ci` | `CLOUDFLARE_API_TOKEN`, `CONVEX_DEPLOY_KEY` |

"Taylored Instruction" holds what the running site needs. This workflow cannot read it:

| Folder | Holds | Read by |
| --- | --- | --- |
| `/next` | The names in `secrets.required` in `wrangler.jsonc` | The running Worker, through an Infisical sync |
| `/shared` | `RESEND_API_KEY`, `FROM_EMAIL` | `/next` and `/convex`, by reference |

The two Convex URLs come from `convex deploy`. GitHub stores no deploy secret.

## Set up before the cutover

None of this deploys anything.

1. **GitHub environment.** In Settings, Environments, `Production` must accept
   deployments only from the branch `main`. Infisical trusts that environment, so this
   limit protects every deploy secret.
2. **Convex key.** In the Convex dashboard, open the production deployment's settings
   and generate a deploy key named `github-actions`. It must start with `prod:` and
   needs `deployment:deploy`, `deployment:env:view` and `deployment:env:write`. Save it
   as `CONVEX_DEPLOY_KEY` in the deploy project's `prod` `/ci`. From here until step 3 of
   the cutover two hosts hold a key, so leave the switch off.
3. **Cloudflare token.** `CLOUDFLARE_API_TOKEN`, in the same folder, needs Workers
   Scripts Edit, Workers KV Storage Edit and Account Settings Read on Taylor Labs, and
   no zone access.
4. **Infisical identity.** Create a machine identity for this workflow alone, with OIDC
   Auth as its only sign-in method:

   | Field | Value |
   | --- | --- |
   | Discovery URL and issuer | `https://token.actions.githubusercontent.com` |
   | Subject | `repo:taylor-labs-co@222641891/taylored-instruction@981819105:environment:Production` |
   | Audience | `https://github.com/taylor-labs-co` |
   | Claim `ref` | `refs/heads/main` |
   | Claim `workflow_ref` | `taylor-labs-co/taylored-instruction/.github/workflows/deploy-production.yml@refs/heads/main` |
   | Access token TTL and max TTL | 600 seconds |

   Give it the role Viewer on "Taylored Instruction Deploy" and add it to no other
   project. Viewer reads the whole project, which is why the deploy secrets have one of
   their own. Never add the identity that crew machines use to this project: every agent
   could then read the deploy keys.

   The numbers in the subject are GitHub's permanent IDs. If a login is refused, compare
   the start of the subject with
   `gh api repos/taylor-labs-co/taylored-instruction/actions/oidc/customization/sub`.
5. **GitHub variable.** On the `Production` environment, set
   `INFISICAL_MACHINE_IDENTITY_ID` to that identity's ID. It is not a secret.
6. **Worker secrets.** In Infisical, add a Cloudflare Workers sync from `prod` `/next`
   in "Taylored Instruction" to the Worker `taylored-instruction`, with the
   variable type Secret and **Prevent secret deletion** on. Deploys keep these values. The settings check stops a deploy
   while any required one is missing.

The first deploy creates the KV namespace. The workflow never changes domains.

## The workers.dev address

`workers_dev` in the `production` part of `wrangler.jsonc` decides whether the Worker
also answers on `workers.dev`. Every deploy applies it, so a change in the Cloudflare
dashboard lasts only until the next one. It is `false`, and it must stay in the file:
without it, production inherits `true` from the preview Worker.

It is on only for the check in the cutover. A test fails if it is on while the Worker's
entry is not `worker/index.ts`, which keeps signed-in responses out of caches.

## Cutover

1. Stop merging to `main`. Wait for Vercel's last production deployment to finish.
2. Merge a PR with two changes. The switch is still off, so merging deploys nothing.
   - In `vercel.json`, add this. Vercel then ignores `main` and keeps building PR
     previews:

     ```json
     "git": { "deploymentEnabled": { "main": false } }
     ```

   - In `wrangler.jsonc`, set the production `workers_dev` to `true`. CI refuses this
     until `worker/index.ts` is the Worker's entry.

3. **Take Convex away from Vercel.** In Vercel, delete `CONVEX_DEPLOY_KEY` for the
   Production environment only; Preview has its own. Then delete that key in the
   Convex dashboard. This is what guarantees a single deployer: a manual redeploy on
   Vercel now fails before it changes Convex or Stripe. The live Vercel site keeps
   working.
4. Set the repository variable `PRODUCTION_DEPLOY_HOST` to `cloudflare`.
5. In Actions, run "Deploy production to Cloudflare" on `main`.
6. Check `https://taylored-instruction.taylor-labs.workers.dev`: pages, `/classes`, the blog and a share
   image. It uses the production backend, so do not place test orders.
7. Attach the apex, `www` and `shop` domains to the Worker. The Cloudflare Migration
   Captain does this.
8. On the real domain, check sign-in by email code and Google, open a checkout, and
   confirm in Stripe that the live webhook still delivers and that there is only one.
9. Merge a PR that sets `workers_dev` back to `false`. Its deploy closes the second
   address.
10. Start merging again.

## Going back to Vercel

**Quick, site only.** Point the domains back at Vercel, whose last production
deployment is still there. Convex stays with GitHub Actions, so stop merging to
`main` until this is settled: a merge would update Convex but not the Vercel site.

**Full.** Hand Convex back in the reverse order, so two hosts never hold a key:

1. Stop merging. Delete `PRODUCTION_DEPLOY_HOST` and wait for any running deploy.
2. Delete `CONVEX_DEPLOY_KEY` from the deploy project's `prod` `/ci`, and that key
   in Convex.
3. Generate a new Convex production key and save it in Vercel's Production
   environment.
4. Remove the `vercel.json` change, and set `workers_dev` to `false` if it is still on.
   That merge makes Vercel deploy production.
5. Point the domains back at Vercel. If `workers.dev` was on, turn it off in the
   Cloudflare dashboard too, because no deploy will do it now. Then start merging again.

## Who can reach the deploy secrets

- GitHub stores none. Infisical gives them only to a run of this workflow file, on
  `main`, in the `Production` environment. That environment accepts only `main`, so a
  pull request run cannot open it, even one that edits the workflow.
- Only this workflow names the environment or asks for an identity token. A test fails
  if another one does.
- Each secret is passed only to the steps that need it, and actions are pinned to
  commits. The identity token is different: GitHub offers it to every step of the job,
  so code that runs here, including installed packages, could sign in and read both
  folders. That is why the identity can open no other project.
- Anyone added to "Taylored Instruction Deploy" in Infisical can read them too, so keep
  that list short and leave crew machines off it.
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
