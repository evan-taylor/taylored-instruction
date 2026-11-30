import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { internal } from "../../convex/_generated/api";
import schema from "../../convex/schema";
import { htmlToMarkdown } from "../../shared/shop/domain";
import { fromShopify, type ShopifyProduct } from "../../shared/shop/shopify";

const modules = import.meta.glob("../../convex/**/*.ts");
const CDN = "https://cdn.shopify.com/s/files/1/0647/6378/9446/files";

const manikin: ShopifyProduct = {
  id: 1,
  title: "PRESTAN Professional Adult Manikin",
  handle: "prestan-professional-adult-manikin",
  body_html:
    "<p>Durable <strong>CPR</strong> manikin.</p><ul><li>Feedback</li><li>Light</li></ul>",
  images: [
    {
      id: 11,
      src: `${CDN}/single.jpg?v=1`,
      alt: "Single manikin",
      position: 1,
    },
    { id: 12, src: `${CDN}/four.jpg?v=1`, alt: null, position: 2 },
  ],
  options: [{ name: "Quantity", values: ["Single", "4 pack"] }],
  variants: [
    {
      id: 101,
      title: "Single",
      option1: "Single",
      option2: null,
      option3: null,
      sku: "PP-AM-100M-MS",
      price: "195.00",
      featured_image: { id: 11 },
    },
    {
      id: 102,
      title: "4 pack",
      option1: "4 pack",
      option2: null,
      option3: null,
      sku: "PP-AM-400M-MS",
      price: "758.00",
      featured_image: { id: 12 },
    },
  ],
};
const kit: ShopifyProduct = {
  id: 2,
  title: "First responder kit",
  handle: "aed-cpr-first-responder-kit",
  body_html: null,
  images: [],
  options: [{ name: "Title", values: ["Default Title"] }],
  variants: [
    {
      id: 201,
      title: "Default Title",
      option1: "Default Title",
      option2: null,
      option3: null,
      sku: "",
      price: "18.00",
    },
  ],
};

function shopify(requests: string[], rateLimitFirst = false) {
  let limited = rateLimitFirst;
  return vi.fn((input: string | URL) => {
    const url = String(input);
    requests.push(url);
    if (limited) {
      limited = false;
      return Promise.resolve(
        new Response("local_rate_limited", {
          status: 429,
          headers: { "retry-after": "1" },
        })
      );
    }
    if (url.startsWith(CDN)) {
      return Promise.resolve(
        new Response(new Blob([url], { type: "image/jpeg" }))
      );
    }
    const path = new URL(url).pathname;
    const body: Record<string, unknown> = {
      "/products.json": { products: [manikin, kit] },
      "/collections.json": {
        collections: [
          {
            id: 1,
            handle: "cpr-manikins",
            title: "CPR Manikins",
            products_count: 1,
          },
          {
            id: 2,
            handle: "hidden-homepage-carousel",
            title: "Hidden: Homepage Carousel",
            products_count: 1,
          },
          {
            id: 3,
            handle: "aed-cabinets",
            title: "AED Cabinets",
            products_count: 0,
          },
        ],
      },
      "/collections/cpr-manikins/products.json": {
        products: [{ handle: manikin.handle }],
      },
    };
    return Promise.resolve(Response.json(body[path] ?? { products: [] }));
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Shopify import", () => {
  it("maps Shopify products, variants, and descriptions", () => {
    const fields = fromShopify(manikin);
    expect(fields.options).toEqual([
      { name: "Quantity", values: ["Single", "4 pack"] },
    ]);
    expect(fields.variants).toEqual([
      expect.objectContaining({
        id: "shopify-101",
        options: ["Single"],
        cents: 19_500,
        sku: "PP-AM-100M-MS",
        image: 0,
      }),
      expect.objectContaining({
        id: "shopify-102",
        options: ["4 pack"],
        cents: 75_800,
        image: 1,
      }),
    ]);
    expect(fields.description).toBe(
      "Durable **CPR** manikin.\n\n- Feedback\n- Light"
    );
    expect(fromShopify(kit)).toMatchObject({
      options: [],
      variants: [{ options: [], cents: 1800, sku: undefined }],
    });
    expect(htmlToMarkdown("<p>A &amp; B<br>C</p>")).toBe("A & B\nC");
    expect(
      htmlToMarkdown("<p><strong> ZOLL AED Plus </strong>is <em></em>ready</p>")
    ).toBe("**ZOLL AED Plus** is ready");
  });

  it("imports products with images and categories, and a re-run changes nothing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 1000 });
    const t = convexTest(schema, modules);
    const requests: string[] = [];
    vi.stubGlobal("fetch", shopify(requests, true));
    const first = await t.action(internal.shopImport.run, {});
    expect(first).toEqual({ products: 2, categories: 1 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(requests[0]).toBe(
      "https://taylored-instruction.myshopify.com/products.json?limit=250&page=1"
    );
    expect(requests[1]).toBe(requests[0]);

    const products = await t.run((ctx) =>
      ctx.db.query("shopProducts").collect()
    );
    const imported = products.find((p) => p.slug === manikin.handle);
    expect(imported).toMatchObject({
      title: manikin.title,
      kind: "physical",
      active: true,
      taxCode: "txcd_99999999",
      shopify: { id: "1", handle: manikin.handle },
    });
    expect(imported?.images.map((i) => i.alt)).toEqual([
      "Single manikin",
      manikin.title,
    ]);
    const categories = await t.run((ctx) =>
      ctx.db.query("shopCategories").collect()
    );
    expect(categories.map((c) => c.slug)).toEqual(["cpr-manikins"]);
    expect(imported?.categoryIds).toEqual([categories[0]?._id]);

    await t.run(async (ctx) => {
      if (!imported) {
        throw new Error("missing");
      }
      await ctx.db.patch(imported._id, {
        active: false,
        variants: imported.variants.map((x) => ({ ...x, stock: 3 })),
      });
    });
    const again = await t.action(internal.shopImport.run, {});
    expect(again).toEqual({ products: 2, categories: 1 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const imageRequests = requests.filter((url) => url.startsWith(CDN));
    expect(imageRequests).toHaveLength(2);
    expect(
      await t.run((ctx) => ctx.db.query("shopProducts").collect())
    ).toHaveLength(2);
    const after = await t.run((ctx) =>
      ctx.db.get(imported?._id ?? products[0]._id)
    );
    expect(after?.active).toBe(false);
    expect(after?.variants.map((x) => x.stock)).toEqual([3, 3]);
    const stored = await t.run((ctx) =>
      ctx.db.system.query("_storage").collect()
    );
    expect(stored).toHaveLength(2);
  });

  it("imports an uploaded products.json when Shopify refuses the server", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 1000 });
    const t = convexTest(schema, modules);
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL) => {
        const url = String(input);
        requests.push(url);
        return Promise.resolve(
          url.startsWith(CDN)
            ? new Response(new Blob([url], { type: "image/jpeg" }))
            : new Response("local_rate_limited", {
                status: 429,
                headers: { "retry-after": "1" },
              })
        );
      })
    );
    const result = await t.action(internal.shopImport.run, {
      catalog: JSON.stringify({ products: [manikin, kit] }),
    });
    expect(result).toEqual({ products: 2, categories: 0 });
    expect(requests.some((url) => url.includes("/products.json?"))).toBe(false);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const products = await t.run((ctx) =>
      ctx.db.query("shopProducts").collect()
    );
    expect(products.map((p) => p.categoryIds)).toEqual([[], []]);
    expect(
      products.find((p) => p.slug === manikin.handle)?.images
    ).toHaveLength(2);
    await expect(
      t.action(internal.shopImport.run, { catalog: "{}" })
    ).rejects.toThrow("products.json");
  }, 30_000);

  it("refuses a domain that isn't a myshopify store", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.action(internal.shopImport.run, { domain: "evil.example.com" })
    ).rejects.toThrow("myshopify.com");
  });
});
