# Registration deployment

Use Bun 1.3.14 and Node 24 (`nvm use`). Install with `bun install --frozen-lockfile`.
`bun run test` runs lint, TypeScript, and registration behavior tests. `bun run build`
builds Next.js without deploying Convex. `vercel.json` owns the hosted install/build
commands, so project dashboard overrides cannot silently change this branch's pipeline.

## Environment ownership

| Setting | Development | Preview | Production |
| --- | --- | --- | --- |
| Convex target | Personal dev deployment | Separate backend per branch | Existing production backend |
| `REGISTRATION_MODE` (Convex) | `test` | `test` | `live` |
| `STRIPE_SECRET_KEY` (both services) | Test account | Test account | Live account |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (Vercel/Next.js) | Matching `pk_test_` key | Matching `pk_test_` key | Matching `pk_live_` key |
| `REGISTRATION_TEST_RECIPIENT` (Convex) | Tester mailbox | Tester mailbox | Not used for customer delivery |
| `SITE_URL` (Convex) | `http://localhost:3000` | Vercel branch URL | Public production origin |
| `REGISTRATION_STRIPE_WEBHOOK_SECRET` (Convex) | Dev endpoint secret | Branch endpoint secret | Production endpoint secret |

`RESEND_API_KEY`, `AUTH_EMAIL_FROM`, `JWT_PRIVATE_KEY`, and `JWKS` must exist in each
Convex deployment. Preserve existing auth identities and signing keys. Google OAuth
also needs its existing `AUTH_GOOGLE_ID`/`AUTH_GOOGLE_SECRET` and the deployment's
callback URL registered with Google. Google/OTP provider acceptance is separate from
build validation. Vercel environment variables do not automatically populate Convex.

Pre-class certificates are checked by TypeSafe's Jev through the Convex AI Gateway,
which authenticates with the deployment's own service token, so there is no API key
to set. `JEV_MODEL` (default `typesafe/jev-1.14`) and `JEV_CONFIDENCE_THRESHOLD`
(default `0.9`, accepted range 0.5–1) are optional Convex variables. Local anonymous
backends cannot reach the gateway, so their uploads always go to staff review.

`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` is public browser configuration, not a Convex
secret. Use the same Stripe account and mode as `STRIPE_SECRET_KEY`. Next.js embeds
public variables at build time, so changes require a new deployment (or restarting
the local development server).

Use a sender on a verified Resend domain. The configured sender is
`Taylored Instruction <info@mail.tayloredinstruction.com>`; the root-domain sender
was rejected by Resend. This sender is configured in Vercel and Convex for production,
preview, and development, plus Convex preview defaults. Preview exposes email-code
login; Google is shown only when both OAuth credentials are configured.

The hosted build runs `convex deploy --cmd 'bun run build:vercel'`. Convex supplies
that backend's client and HTTP URLs. The build script sets `SITE_URL` and registration
mode, validates backend prerequisites, creates or updates the matching Stripe endpoint,
and saves newly issued signing secrets directly to Convex. Existing endpoints require
their existing secret; builds do not rotate secrets. It then builds Next.js, and Convex
pushes the functions/schema only after the frontend build succeeds. The Cloudflare
deploy, switched off for now, follows the same steps; both use
`scripts/registration-backend.ts`. See [cloudflare-production.md](cloudflare-production.md). This requires the
Stripe key to have webhook endpoint management permission.

New preview backends inherit the project's preview defaults (test Stripe credential,
test mailbox, sender, Resend, auth signing keys, and internal email secret). The script
fills in their unique site URL and webhook secret. Never put a live key in preview
defaults. Fixture password auth is forbidden on hosted builds.

### Preview webhook lifecycle

Preview builds tag test endpoints with `repository=taylor-labs-co/taylored-instruction`,
`environment=preview`, and the exact `VERCEL_GIT_COMMIT_REF` as `branch`. Production
endpoints are never tagged or cleaned up. Cleanup requires all tags, test mode, and
an exact `https://<deployment>.convex.site/registration/stripe` URL; legacy unowned
and development endpoints require manual review, not automatic adoption by cleanup.
An existing endpoint at the current preview's exact URL is tagged when the build
updates it, and still requires its signing secret in Convex.

The cleanup workflow runs every six hours, on every push to `main`, and manually. It always
checks out the trusted default branch, never a PR head, and uses read-only GitHub
contents/pull-request permissions. Configure the repository Actions secret
`STRIPE_PREVIEW_SECRET_KEY` with a **test** Stripe key for the same account as preview
defaults, with webhook endpoint management access. The workflow becomes effective
once it exists on the default branch; no live key belongs in this secret.

The repository moved from `evan-taylor` to `taylor-labs-co`. Cleanup accepts a tag
with either owner and no other, and finds the repository by its GitHub ID, which a
transfer keeps. Do not create a repository or fork at the old name: GitHub would
stop redirecting it, and open branches from before this change still look there.

Cleanup verifies GitHub state before deletion. Any open PR on the exact repository
branch protects it. Once every PR on the branch is merged or closed, its endpoint
can be removed: a merge triggers cleanup through its push to `main`, the schedule
catches PRs closed without merging, and the next preview build sweeps before
creating its own endpoint. There is no trigger for closing a PR, because GitHub
blocks `pull_request_target` in public repositories by default.
Stripe allows only 16 test endpoints, so there is no grace period. Branches with
no PR are retained unless GitHub confirms the branch was deleted. Unknown state,
API errors, and rate limits fail closed. Reopening a PR after cleanup needs a new
preview build to create an endpoint and replace its Convex signing secret.

Before creating an endpoint, preview builds attempt the same cleanup and protect
their own branch. Public GitHub API access needs no token; optional `GITHUB_TOKEN`
in the build environment raises its rate limit. Existing endpoints remain reusable
when GitHub is unavailable. At Stripe's 16-endpoint test cap, builds fail with an
actionable message rather than deleting active/unverifiable endpoints or silently
disabling webhooks. Creation retries use an idempotency key derived from the URL
and a hash of the previous Convex signing secret: successful recreation advances
that state, avoiding reuse of a deleted endpoint's cached creation response.

Card payment uses a Checkout Session in `ui_mode: "elements"`: Stripe still owns line
items, Stripe Tax, and settlement, but the Payment and Billing Address Elements render
on `/s/<code>` and `/registration/payment`, so seats are held for 15 minutes with a
visible timer instead of the 30-minute hosted-page minimum. The expiry worker closes
the Stripe session when the hold ends. Set `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` on
Vercel for each environment; the build rejects a key whose mode differs from the
Convex secret key.

Stripe endpoints subscribe to Checkout completion/expiration/async success/failure,
refund created/updated, and invoice paid/voided/marked-uncollectible events. Both
Checkout and invoices validate the configured payment mode before settlement.
Production email uses each queued recipient; test email always goes to the configured
tester mailbox. The staff test-email tool still requires its explicit safe mailbox.

## Local setup

Copy `.env.example` to ignored `.env.local`, or pull the Vercel development environment
into a temporary file and merge it with existing local settings. Keep local
`CONVEX_DEPLOYMENT` and `NEXT_PUBLIC_CONVEX_URL` pointed at the same dev backend.
Configure Convex secrets with `bunx convex env set NAME` (stdin is supported), then run
`bun run dev:full`. This keeps a local backend alive; `convex dev --once` only syncs
once and exits. See [the development guide](development.md) before selecting a
backend or supplying integration credentials. Do not copy production credentials into dev.
The shared registration mode defaults to `test` when unset and rejects invalid modes.

## Upgrade notes and release checks

Dependencies were refreshed on October 21, 2026, including Next 16.4.2, React 19.3.1,
Convex 1.47, Sentry 11.8, and Ultracite 8. Biome is intentionally pinned to 2.5.15:
Biome 2.6.2 removed the nursery rule used by Ultracite 8.0.1 and cannot load that preset.
Convex Auth remains on its stable v1 line to preserve passwordless email-code support.
Sentry's build wrapper now imports from `@sentry/nextjs/config`, as required by v11.
Vercel and `engines.node` both use `24.x` to avoid the old open-ended major override.
Partial prefetching explicitly retains the prior behavior during this dependency update.

Configuration is not payment acceptance: run a test Checkout, invoice, signed webhook,
refund, and student sign-in flow before enabling native booking links. Stripe Tax must
have the business address and appropriate tax registrations configured by the account
owner. No live purchase, refund, or customer email is needed for build verification.
Marketing pages and the header link to the in-house registration routes.
This PR does not migrate auth, merge itself, or deploy the production application.

## Hosted preview acceptance (October 21, 2026)

On the PR 79 branch preview (`blissful-snake-462`), using a labeled QA self-paced
offering, Stripe sandbox cards, and the designated tester inbox:

- Email OTP delivered and login opened the account and registration admin.
- Checkout charged $10.89 ($10 tuition plus $0.89 tax); the signed Stripe webhook
  settled the order and the success page confirmed the same total.
- Receipt and attendee confirmation emails arrived in the tester inbox.
- Admin refunded $5, then the remaining $5.89 including tax; the order showed
  $10.89 refunded without canceling enrollment.
- Group enrollment issued invoice TI-2026-0001; its hosted page accepted a $10.89
  sandbox payment, and the webhook marked the invoice Paid Online and order paid.
- The invoice email and secure portal access email arrived in the tester inbox.
- Confirming the emailed portal link opened both attendee registrations and purchaser
  orders, including the refunded balance.

These are sandbox acceptance results, not live-charge or Google OAuth validation.

## Unified sign-in (October 22, 2026)

The separate portal magic link was removed. Students, purchasers, instructors, and
staff all sign in through Convex Auth: a six-digit code emailed to the address they
registered with, or Google. `/registrations` shows that form inline and then lists
whatever the signed-in account's verified email holds. Consequences for operators:

- Sign-in code emails now follow `REGISTRATION_MODE`: outside live mode they go to
  `REGISTRATION_TEST_RECIPIENT`, so that variable must be set on every non-production
  Convex deployment or email sign-in fails there with a configuration error.
- Every student who signs in gets a `users` row. Accounts carry no privileges; admin
  and instructor access still come from the allowlist and `profiles.isInstructor`.
- After deploying, run the internal mutation `registrationMigration:purgeLegacyPortalGrants`
  from the dashboard until it reports zero grants and jobs, then remove the deprecated
  `registrationGrants` table and `registrationJobs.portalToken` field from the schema.
- Portal sessions last as long as any other Convex Auth session rather than 24 hours.
  The portal page offers sign-out through the account menu.

## Short session share links

New sessions use 10-character codes at `/s/<code>`. After deploying the schema
and backend, run the internal mutation `registrationMigration:shortenSessionLinks`
with `{"cursor":null}`. If `isDone` is false, run it again with the returned
`cursor`, repeating until `isDone` is true. Each call processes at most 100
sessions; restarting from null is safe.

The migration stores the original code as `legacyCode`, so previously shared
URLs keep resolving to the same session with the same publication and visibility
checks. Admin copy buttons, MCP responses, and public listings use the shortened
code automatically. Session edits retain both codes. This migration does not
send notifications or change meeting, enrollment, or payment data.

## Registration email and material activity

The admin registration management panel includes email history (attendee jobs
plus receipt/payment-request/invoice jobs for the order) and authenticated portal
material-link requests. MCP exposes the same admin-only data through
`get_registration_activity({ seatId })`.

After deploying the schema/functions and frontend, configure a Resend webhook at
`https://<deployment>.convex.site/registration/resend` and securely set its signing
secret as `RESEND_WEBHOOK_SECRET` **in Convex**. Subscribe to `email.sent`,
`email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained`,
`email.failed`, `email.suppressed`, `email.opened`, and `email.clicked`. Keep domain
open and click tracking enabled in Resend. Use separate endpoints/secrets for
production and test deployments. No credentials are set by this code change.

Verification uses the raw body and Svix headers. Events are deduplicated by
webhook message ID and stored by provider email ID, including events arriving
before a send result is saved. Late events preserve earliest/latest engagement
timestamps without reverting the most recent delivery status. No full clicked
URLs, access codes, user agents, or IP addresses are stored. Test sends show the
actual redirected recipient for newly sent jobs.

Existing job history is visible, but earlier open/click history is not backfilled.
Resend event replay can populate retained events for matching provider IDs.
“No recorded activity” does not mean “unopened.” Mail privacy features and link
scanners can generate events. Portal access is recorded only when the verified
attendee explicitly opens a ready material; ordinary portal reads do not count.
This records a link request, not a completed download, code redemption, or
external LMS completion. Direct material links already in emails do not produce
portal-access events (their clicks may appear in email tracking). History queries
are bounded to 201 records per source and explicitly report truncation.
