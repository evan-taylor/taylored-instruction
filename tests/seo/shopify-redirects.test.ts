import { createRequire } from "node:module";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { describe, expect, it } from "vitest";

type Redirect = {
  source: string;
  destination: string;
  permanent?: boolean;
  has?: { type: string; value?: string }[];
};
type NextConfig = { redirects: () => Promise<Redirect[]> };

const nextConfig = createRequire(import.meta.url)(
  "../../next.config.js"
) as NextConfig;
const SHOPIFY_HOST = "shop.tayloredinstruction.com";
const PARAM = /:(\w+)\*?/gu;

async function shopifyRules() {
  const rules = await nextConfig.redirects();
  return rules.filter((rule) =>
    rule.has?.some(
      (item) => item.type === "host" && item.value === SHOPIFY_HOST
    )
  );
}

/** Where Next sends a path on the old storefront host: the first matching rule. */
async function resolve(path: string) {
  for (const rule of await shopifyRules()) {
    const params = getPathMatch(rule.source)(path);
    if (params) {
      return rule.destination.replaceAll(PARAM, (_, name: string) =>
        [params[name]].flat().join("/")
      );
    }
  }
}

describe("Shopify storefront redirects", () => {
  it("are permanent and go to the apex domain", async () => {
    const rules = await shopifyRules();
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect(rule.permanent).toBe(true);
      expect(
        rule.destination.startsWith("https://tayloredinstruction.com/shop")
      ).toBe(true);
    }
  });

  it.each([
    [
      "/product/zoll-aed-plus",
      "https://tayloredinstruction.com/shop/zoll-aed-plus",
    ],
    [
      "/products/zoll-aed-plus",
      "https://tayloredinstruction.com/shop/zoll-aed-plus",
    ],
    [
      "/collections/aeds/products/zoll-aed-plus",
      "https://tayloredinstruction.com/shop/zoll-aed-plus",
    ],
    ["/search/aeds", "https://tayloredinstruction.com/shop/category/aeds"],
    ["/collections/aeds", "https://tayloredinstruction.com/shop/category/aeds"],
    ["/collections/all", "https://tayloredinstruction.com/shop"],
    ["/search", "https://tayloredinstruction.com/shop"],
    ["/", "https://tayloredinstruction.com/shop"],
    ["/pages/contact", "https://tayloredinstruction.com/shop"],
    ["/cart", "https://tayloredinstruction.com/shop"],
  ])("sends %s to %s", async (path, destination) => {
    expect(await resolve(path)).toBe(destination);
  });
});
