import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock("vinext/server/fetch-handler", () => ({
  default: { fetch: mocks.fetch },
}));

const WORKER_ENTRY = "worker/index.ts";
const PRIVATE = "private, no-store";
const OG_CACHE = "public, max-age=86400, s-maxage=31536000";
const BUILD_FILE_CACHE = "public, max-age=31536000, immutable";
const SESSION =
  "theme=dark; __Host-__convexAuthJWT=test; __Host-__convexAuthRefreshToken=test";
const REFRESHED = "__Host-__convexAuthJWT=new; Path=/; Secure; HttpOnly";

const send = async (
  response: Response,
  { cookie, path = "/bls" }: { cookie?: string; path?: string } = {}
) => {
  mocks.fetch.mockResolvedValue(response);
  const { default: worker } = await import("@/worker/index");
  return worker.fetch(
    new Request(`https://example.test${path}`, {
      headers: cookie ? { Cookie: cookie } : {},
    }),
    {},
    {}
  );
};

beforeEach(() => {
  mocks.fetch.mockReset();
});

it("is the entry the Worker deploys", () => {
  expect(readFileSync("wrangler.jsonc", "utf8")).toContain(
    `"main": "${WORKER_ENTRY}"`
  );
});

it.each([
  ["a page", 200, { "Content-Type": "text/html" }],
  ["navigation data", 200, { "Content-Type": "text/x-component" }],
  [
    "navigation data marked shared",
    200,
    {
      "Content-Type": "text/x-component",
      "Cache-Control": "s-maxage=31536000, stale-while-revalidate",
      "CDN-Cache-Control": "max-age=60",
      "Cloudflare-CDN-Cache-Control": "max-age=60",
    },
  ],
  [
    "a server action",
    200,
    {
      "Content-Type": "text/x-component",
      "Cache-Control": "no-cache, no-store, max-age=0, must-revalidate",
    },
  ],
  ["a redirect", 308, { Location: "https://example.test/bls" }],
  ["a missing page", 404, { "Content-Type": "text/html" }],
])("keeps %s private for a signed-in visitor", async (_, status, headers) => {
  const response = await send(new Response("body", { status, headers }), {
    cookie: SESSION,
  });

  expect(response.status).toBe(status);
  expect(response.headers.get("Cache-Control")).toBe(PRIVATE);
  expect(response.headers.has("CDN-Cache-Control")).toBe(false);
  expect(response.headers.has("Cloudflare-CDN-Cache-Control")).toBe(false);
  expect(await response.text()).toBe("body");
});

it.each([
  "__convexAuthJWT=test",
  "__convexAuthRefreshToken=test",
  "__Host-__convexAuthRefreshToken=test",
])("recognizes a session from %s alone", async (cookie) => {
  const response = await send(new Response("body"), { cookie });

  expect(response.headers.get("Cache-Control")).toBe(PRIVATE);
});

it("keeps a public response private when it sets a session cookie", async () => {
  const headers = new Headers({
    "Content-Type": "image/png",
    "Cache-Control": OG_CACHE,
  });
  headers.append("Set-Cookie", "theme=dark; Path=/");
  headers.append("Set-Cookie", REFRESHED);

  const response = await send(new Response("png", { headers }), {
    path: "/api/og",
  });

  expect(response.headers.get("Cache-Control")).toBe(PRIVATE);
  expect(response.headers.getSetCookie()).toHaveLength(2);
});

it("marks a redirect whose headers cannot be changed in place", async () => {
  const response = await send(
    Response.redirect("https://example.test/my-account", 307),
    { cookie: SESSION, path: "/login" }
  );

  expect(response.status).toBe(307);
  expect(response.headers.get("Location")).toBe(
    "https://example.test/my-account"
  );
  expect(response.headers.get("Cache-Control")).toBe(PRIVATE);
});

it("leaves signed-out responses cacheable", async () => {
  const response = await send(
    new Response("rss", {
      headers: { "Cache-Control": "public, s-maxage=300" },
    }),
    { cookie: "theme=dark; not__convexAuthJWT=test" }
  );

  expect(response.headers.get("Cache-Control")).toBe("public, s-maxage=300");
});

const sendBuildFile = async (file: Response) => {
  const assets = { fetch: vi.fn().mockResolvedValue(file) };
  const { default: worker } = await import("@/worker/index");
  const response = await worker.fetch(
    new Request("https://example.test/_next/static/chunks/app.js", {
      headers: { Cookie: SESSION },
    }),
    { ASSETS: assets },
    {}
  );
  return { assets, response };
};

it("does not let a browser remember that a build file is missing", async () => {
  const { assets, response } = await sendBuildFile(
    new Response(null, {
      status: 404,
      headers: { "Cache-Control": BUILD_FILE_CACHE },
    })
  );

  expect(assets.fetch).toHaveBeenCalledOnce();
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(response.status).toBe(404);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
});

it("keeps build files cached for a year", async () => {
  const { assets, response } = await sendBuildFile(
    new Response("script", { headers: { "Cache-Control": BUILD_FILE_CACHE } })
  );

  expect(assets.fetch).toHaveBeenCalledOnce();
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(response.headers.get("Cache-Control")).toBe(BUILD_FILE_CACHE);
  expect(await response.text()).toBe("script");
});

it("runs the Worker for build files too", () => {
  expect(readFileSync("wrangler.jsonc", "utf8")).toContain(
    '"run_worker_first": true'
  );
});

it("leaves images cacheable for signed-in visitors", async () => {
  const response = await send(
    new Response("png", {
      headers: { "Content-Type": "image/png", "Cache-Control": OG_CACHE },
    }),
    { cookie: SESSION, path: "/api/og" }
  );

  expect(response.headers.get("Cache-Control")).toBe(OG_CACHE);
});
