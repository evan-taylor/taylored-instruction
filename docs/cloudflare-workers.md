# Cloudflare Workers build

The site builds for two hosts from the same code. Vercel runs `next build`
(`bun run build:vercel`) and serves production. Cloudflare Workers runs
[vinext](https://vinext.dev), which rebuilds the Next.js API on Vite, and only
serves a preview for now. The production deploy is built but switched off; see
[cloudflare-production.md](cloudflare-production.md).

| Command | What it does |
| --- | --- |
| `bun run build:workers` | Builds the Worker into `dist/` |
| `bun run preview:workers` | Runs that build locally in workerd |
| `bun run deploy:workers` | Builds, then deploys the preview Worker in `wrangler.jsonc` |
| `bun run build:cloudflare` | Production only, run by GitHub Actions inside `convex deploy` |

`NEXT_PUBLIC_*` values are fixed at build time, so set them before building.
Server-only values are Worker secrets (`wrangler secret put`). For a local
preview, put them in `dist/server/.dev.vars`, which each build clears.

With `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT` set, the build uploads
source maps to Sentry and then deletes them from `dist/`. Without them it makes none.

## Why vinext

Measured December 30, 2026 with Next 16.4.2. This site has Cache Components on,
and OpenNext 1.21.2 does not fully support them: under mixed traffic in workerd,
pages hung and missing products returned 500. The same traffic on vinext 1.4.9
had no failures. vinext is still beta, so its version is pinned.

## Writing code that runs on both

- Put `"use cache"` inside the function, not at the top of a page file. vinext
  drops `export const metadata` from a file-level cached page, and the page then
  shows the home page's title and canonical URL.
- Do not read the clock while a module loads. Workers report 1970 there.
- Do not read project files with a path built from `process.cwd()`. Use
  `fs.readFileSync(fileURLToPath(new URL("./file", import.meta.url)))` with a
  literal path, which the Workers build inlines.
- Do not keep a pending promise, queue or lock at module level. On Workers, a
  promise never settles once the request that started it has ended, so one
  visitor leaving early breaks the page for everyone waiting on it. Finished
  values are safe to keep. Local workerd does not show this; test the hosted
  preview while dropping connections and watch `wrangler tail`.

## Caching

`"use cache"` entries live in the `VINEXT_KV_CACHE` KV namespace. KV is
eventually consistent: after `revalidateTag`, other Cloudflare locations can
serve the old page for about a minute.

`worker/index.ts` is the Worker's entry. It sends `Cache-Control: private,
no-store` on every response to a signed-in visitor, and on any response that sets
a session cookie, because those can carry the session token. Images, fonts,
stylesheets and scripts keep their own caching unless they set that cookie.

It also serves `/_next/static`, so that a missing file is sent with `no-store`.
Cloudflare's own 404 there carries the files' one-year cache header, and a browser
would remember that the file is missing. Each of these files therefore counts as a
Worker request. Vercel
does not run this file. Do not add a Cloudflare "cache everything" rule.

## Plan and limits

Production needs Workers Paid. On the hosted preview, pages used 50 to 75 ms of
CPU at the median and up to 475 ms, and share images about 450 ms. The Free plan
allows 10 ms per request, and under load it ended some requests with a 503. Size is not the constraint: the Worker is about 3 MiB
compressed.

## Search engines

`next.config.js` sends `X-Robots-Tag: noindex, nofollow` on every `workers.dev`
host.
