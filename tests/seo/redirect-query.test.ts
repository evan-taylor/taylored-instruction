import { createRequire } from "node:module";
import {
  matchRedirect,
  preserveRedirectDestinationQuery,
  requestContextFromRequest,
} from "vinext/config/config-matchers";
import { expect, it } from "vitest";
import { createAppRscRequestHandler } from "../../node_modules/vinext/dist/server/app-rsc-handler.js";

type Redirects = Parameters<typeof matchRedirect>[1];
type NextConfig = { redirects: () => Promise<Redirects> };

const nextConfig = createRequire(import.meta.url)(
  "../../next.config.js"
) as NextConfig;

const APEX = "https://tayloredinstruction.com";
const WWW = "https://www.tayloredinstruction.com";
const SHOP = "https://shop.tayloredinstruction.com";
const AWKWARD = "?x=1&x=2&y=a%20b%26c&e=&f&u=%E2%9C%93&path=other&handle=other";

const redirectFor = async (address: string) => {
  const { pathname, search } = new URL(address);
  const context = requestContextFromRequest(new Request(address));
  const match = matchRedirect(pathname, await nextConfig.redirects(), context);
  return (
    match &&
    preserveRedirectDestinationQuery(
      match.destination,
      search,
      match.destinationQuery
    )
  );
};

it.each([
  [`${WWW}/login?code=abc&state=z`, `${APEX}/login?code=abc&state=z`],
  [`${WWW}/blog/x${AWKWARD}`, `${APEX}/blog/x${AWKWARD}`],
  [`${WWW}/login`, `${APEX}/login`],
  [`${SHOP}/products/abc${AWKWARD}`, `${APEX}/shop/abc${AWKWARD}`],
  [
    `${SHOP}/collections/new/products/abc?variant=9`,
    `${APEX}/shop/abc?variant=9`,
  ],
  [`${SHOP}/collections/all?page=2`, `${APEX}/shop?page=2`],
  [`${SHOP}/search/aeds?q=a%20b`, `${APEX}/shop/category/aeds?q=a%20b`],
  [`${SHOP}/?utm_source=x`, `${APEX}/shop?utm_source=x`],
  [`${SHOP}/`, `${APEX}/shop`],
  [`${APEX}/ecards?x=1&x=2`, "/instructor/shop?x=1&x=2"],
  [`${APEX}/basic-life-support/a?x=1`, "/bls?x=1#red-cross-bls"],
])("redirects %s to %s", async (address, expected) => {
  expect(await redirectFor(address)).toBe(expected);
});

it("keeps the query when a link inside the site is redirected", async () => {
  const handle = createAppRscRequestHandler({
    basePath: "",
    configHeaders: [],
    configRedirects: await nextConfig.redirects(),
    configRewrites: { beforeFiles: [], afterFiles: [], fallback: [] },
    registerCacheAdapters: () => null,
    skipTrailingSlashRedirect: true,
  } as unknown as Parameters<typeof createAppRscRequestHandler>[0]);

  const response = await handle(
    new Request(`${APEX}/ecards?x=1&x=2`, { headers: { RSC: "1" } }),
    null
  );

  expect(response.status).toBe(308);
  const { pathname, searchParams } = new URL(
    response.headers.get("Location") ?? ""
  );
  expect(pathname).toBe("/instructor/shop");
  expect(searchParams.getAll("x")).toEqual(["1", "2"]);
});
