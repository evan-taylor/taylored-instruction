# Taylored Instruction

The website and operations platform for [Taylored Instruction](https://tayloredinstruction.com), a CPR, BLS, first aid and lifeguarding training company based in Vancouver, Washington. It serves the public marketing site and runs class registration, payments, certificates and the shop.

## Features

- Marketing pages for American Red Cross, American Heart Association and HSI courses, with city landing pages, structured data and a Revnu-hosted blog.
- Class registration at `/classes`, `/courses/[slug]` and `/s/[code]`, with Stripe payments, group requests, invitations and a student portal at `/registrations`.
- Certificates and eCards: emailing completion certificates and eCard keycodes, and checking uploaded prerequisite certificates.
- An in-house shop at `/shop` for eCards, manuals and equipment, sharing Stripe Tax and keycode inventory with registration (see [docs/shop.md](docs/shop.md)).
- Admin and instructor workspaces for scheduling courses, rosters, instructor invitations and certification tracking.
- Transactional email built with React Email and sent through Resend.
- An MCP server at `/api/mcp` that gives AI agents admin access (see [docs/mcp.md](docs/mcp.md)).

## Stack

- [Next.js 16](https://nextjs.org) (App Router) and React 19
- [Convex](https://convex.dev) for the database, backend functions, scheduled jobs and auth (Convex Auth with Google and email codes)
- [Stripe](https://stripe.com) for payments and tax
- [Resend](https://resend.com) and React Email for email
- [PostHog](https://posthog.com) for analytics and [Sentry](https://sentry.io) for error reporting
- Tailwind CSS 4, Radix UI and Biome through [Ultracite](https://www.ultracite.ai)
- [Bun](https://bun.sh) 1.3.14 and Node 24, deployed on Vercel

## Local development

Install Node 24 (`nvm use`) and Bun 1.3.14, then:

```bash
bun install --frozen-lockfile
bun run dev:full
```

`dev:full` starts a Convex backend, syncs functions and generated types, writes the Convex URLs to `.env.local`, and starts Next.js on http://localhost:3000. With no Convex credentials it uses Convex's anonymous local backend, so you get an isolated database. Keep the command running, since the local backend stops when `convex dev` exits. To run the two halves in separate terminals, use `bun run dev:convex` and `bun run dev`.

Always develop against your own isolated backend, never a shared or production deployment. [docs/development.md](docs/development.md) covers backend selection, which runtime owns which setting, and how to test integrations safely.

## Environment variables

[.env.example](.env.example) lists every variable the code reads, grouped by where it is configured. Copy it to `.env.local` and fill in only what you need.

- **Next.js** (`.env.local` or the hosting provider): `NEXT_PUBLIC_CONVEX_URL`, `NEXT_PUBLIC_BASE_URL`, the Stripe, Resend, Notion, Revnu, PostHog and Sentry settings.
- **Convex** (`bunx convex env set NAME`): auth signing keys, `SITE_URL`, `REGISTRATION_MODE`, Stripe and Resend secrets, and registration test settings.
- **Build and CI only**: `SENTRY_AUTH_TOKEN`, `CONVEX_DEPLOY_KEY` and `STRIPE_PREVIEW_SECRET_KEY`.

Next.js variables are not visible to Convex functions, and the reverse is also true. Most integrations are optional: without them the related feature is disabled or renders an empty state. Use Stripe test keys and `REGISTRATION_MODE=test` outside production.

## Scripts

| Command | What it does |
| --- | --- |
| `bun run dev` | Next.js dev server on port 3000 |
| `bun run dev:convex` | Keep the selected Convex backend synced |
| `bun run dev:full` | Convex sync plus Next.js |
| `bun run lint` | Ultracite (Biome) check |
| `bun run type-check` | TypeScript for the app and the Convex project |
| `bun run test` | Lint, type-check and the Vitest suite |
| `bun run test:behavior` | Vitest only |
| `bun run test:e2e` | Playwright, against a running app and an isolated backend |
| `bun run test:e2e:install` | Install Playwright's Chromium |
| `bun run build` | Production Next.js build (does not deploy Convex) |
| `bun run start` | Serve the production build |

## Testing

`bun run test` needs no service credentials: Vitest runs Convex functions against in-memory fixtures with [convex-test](https://www.npmjs.com/package/convex-test). Playwright scenarios need a running app and a prepared isolated backend; see [docs/plans/registration-validation.md](docs/plans/registration-validation.md). Never send test email to real customers. In test mode, registration mail is redirected to `REGISTRATION_TEST_RECIPIENT`, but the contact form sends real email when Resend is configured.

## Project structure

```
app/(marketing)   Public marketing and content pages
app/(app)         Registration, shop checkout, portal, instructor and admin routes
app/api           Route handlers (MCP, Stripe checkout, OG images, CMS revalidation, email)
components/       React components, grouped by feature
convex/           Convex schema, queries, mutations, actions, HTTP routes and crons
emails/           React Email templates
lib/              Client and server helpers (SEO, analytics, catalog, Stripe)
shared/           Code shared by Next.js and Convex (pricing, validation, policy)
tests/            Vitest suites and Playwright specs
scripts/          Build and maintenance scripts
docs/             Development, deployment and feature notes
```

## Contributing

Issues and pull requests are welcome. Before opening a pull request:

1. Run `bun run test` and `bun run build`, and make sure both pass.
2. Follow the code rules in [AGENTS.md](AGENTS.md). A Lefthook pre-commit hook runs `bunx ultracite fix` on staged files.
3. Keep changes focused and describe the behavior they change.

Don't commit secrets or real student data. Report security issues privately as described in [SECURITY.md](SECURITY.md).

## License

The code is released under the [MIT License](LICENSE). Course names and certification brands (American Red Cross, American Heart Association, HSI) belong to their owners and are not covered by this license.
