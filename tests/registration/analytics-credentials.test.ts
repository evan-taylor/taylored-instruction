import { createRequire } from "node:module";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyAppMiddleware } from "../../node_modules/vinext/dist/server/app-middleware.js";
import { createAppRscRequestHandler } from "../../node_modules/vinext/dist/server/app-rsc-handler.js";
// biome-ignore lint/performance/noNamespaceImport: vinext runs the whole module.
import * as proxyModule from "../../proxy";

const state = vi.hoisted(() => {
  // next.config.js adds the Sentry rewrite only when all three are set.
  vi.stubEnv("SENTRY_ORG", "test");
  vi.stubEnv("SENTRY_PROJECT", "test");
  vi.stubEnv("SENTRY_AUTH_TOKEN", "test");
  return { request: null as Request | null };
});

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: () => state.request && new NextRequest(state.request).cookies,
  headers: () => state.request?.headers,
}));

type Rewrite = { source: string; destination: string };
type NextConfig = { rewrites: () => Promise<Rewrite[]> };

const nextConfig = createRequire(import.meta.url)(
  "../../next.config.js"
) as NextConfig;
const rewrites = await nextConfig.rewrites();

const SITE = "https://example.test";
const SENTRY_QUERY = "?o=1&p=2&r=us";
const CREDENTIALS = {
  Cookie:
    "__Host-__convexAuthJWT=test; __Host-__convexAuthRefreshToken=test; ti_order_access=test",
  Authorization: "Bearer test",
};
const KEPT = {
  "content-type": "text/plain",
  "user-agent": "Test browser",
  "x-forwarded-for": "203.0.113.7",
};

const paths = rewrites
  .filter(({ destination }) => destination.startsWith("http"))
  .flatMap(({ source }) => {
    const path = source.replace("(/?)", "");
    return ["/e", "/file.js", "/1.2.3/file.js", ""].map((rest) =>
      path.replace("/:path*", rest)
    );
  });
// Rewrites ignore letter case, so the proxy must too.
const addresses = [
  ...new Set([...paths, "/INGEST/static/file.js", "/Monitoring"]),
].map((path) => `${SITE}${path}${SENTRY_QUERY}`);

const handle = createAppRscRequestHandler({
  basePath: "",
  clearRequestContext: () => null,
  configHeaders: [],
  configRedirects: [],
  configRewrites: { beforeFiles: [], afterFiles: rewrites, fallback: [] },
  matchRoute: () => null,
  publicFiles: new Set(),
  registerCacheAdapters: () => null,
  runMiddleware: (options: object) =>
    applyAppMiddleware({
      ...options,
      basePath: "",
      filePath: "proxy.ts",
      i18nConfig: null,
      isProxy: true,
      module: proxyModule,
      skipTrailingSlashRedirect: true,
      trailingSlash: false,
    } as unknown as Parameters<typeof applyAppMiddleware>[0]),
  setNavigationContext: () => null,
  skipTrailingSlashRedirect: true,
} as unknown as Parameters<typeof createAppRscRequestHandler>[0]);

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://backend.example.test");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("covers PostHog and Sentry", () => {
  expect(paths).toContain("/ingest/e");
  expect(paths).toContain("/ingest/static/1.2.3/file.js");
  expect(paths).toContain("/monitoring");
});

it.each(addresses)(
  "forwards %s without the visitor's credentials",
  async (address) => {
    const upstream = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(new Response("ok"))
    );
    vi.stubGlobal("fetch", upstream);
    const request = new Request(address, {
      method: "POST",
      body: "event",
      headers: { ...CREDENTIALS, ...KEPT },
    });
    state.request = request;

    const response = await handle(request, null);

    expect(await response.text()).toBe("ok");
    expect(upstream).toHaveBeenCalledOnce();
    const [url, init] = upstream.mock.calls[0] ?? [];
    expect(new URL(url ?? "").hostname).not.toBe("backend.example.test");
    const sent = new Headers(init?.headers);
    expect(sent.has("cookie")).toBe(false);
    expect(sent.has("authorization")).toBe(false);
    expect(Object.fromEntries(sent)).toMatchObject(KEPT);
    expect(await new Response(init?.body).text()).toBe("event");
  }
);

it.each(addresses)("runs on %s under Next.js", (url) => {
  expect(
    unstable_doesMiddlewareMatch({ config: proxyModule.config, url })
  ).toBe(true);
});
