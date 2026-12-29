import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ConvexHttpClient } from "convex/browser";
import type { FunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { publicAddress, publicLookup } from "../../lib/mcp/images";
import { createMcpServer } from "../../lib/mcp/server";
import { ADMIN_EMAILS } from "../../shared/adminEmails";

const modules = import.meta.glob("../../convex/**/*.ts");

const prices = vi.hoisted(
  () =>
    new Map<
      string,
      {
        unit_amount: number;
        currency: string;
        active: boolean;
        product: { name: string; active: boolean; images: string[] };
      }
    >()
);

vi.mock("stripe", async (original) => {
  const actual = await original<typeof import("stripe")>();
  class FakeStripe {
    static readonly errors = actual.default.errors;
    readonly prices = {
      retrieve: (id: string) => {
        const price = prices.get(id);
        if (!price) {
          throw new Error(`No such price: '${id}'`);
        }
        return Promise.resolve({ id, ...price });
      },
    };
  }
  return { default: FakeStripe };
});

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
type Remote = (url: string) => Response;
const remote = new Map<string, Remote>();
const image = () =>
  new Response(PNG, { headers: { "content-type": "image/png" } });

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const admin = await ctx.db.insert("users", {
      email: ADMIN_EMAILS[0],
      emailVerificationTime: Date.now(),
    });
    const staffer = await ctx.db.insert("users", {
      email: "teacher@example.test",
      emailVerificationTime: Date.now(),
    });
    await ctx.db.insert("profiles", { userId: staffer, isInstructor: true });
    const category = await ctx.db.insert("shopCategories", {
      title: "eCards",
      slug: "ecards",
      sortOrder: 1,
    });
    return { admin, staffer, category };
  });
  const admin = t.withIdentity({ subject: `${ids.admin}|session` });
  const uploads: string[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (init?.method === "POST") {
        uploads.push(url);
        const blob = init.body as Blob;
        const storageId = await t.run((ctx) => ctx.storage.store(blob));
        return Response.json({ storageId });
      }
      const respond = remote.get(url);
      return respond ? respond(url) : new Response("missing", { status: 404 });
    }
  );
  type Ref = FunctionReference<"query" | "mutation" | "action">;
  const convex = {
    query: (ref: Ref, args: never) =>
      admin.query(ref as FunctionReference<"query">, args),
    mutation: (ref: Ref, args: never) =>
      admin.mutation(ref as FunctionReference<"mutation">, args),
    action: (ref: Ref, args: never) =>
      admin.action(ref as FunctionReference<"action">, args),
  } as unknown as ConvexHttpClient;
  const server = createMcpServer({
    convex,
    actor: { userId: ids.admin, email: ADMIN_EMAILS[0] ?? "", label: "Test" },
    siteUrl: "https://example.test",
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    return {
      error: result.isError ? text : undefined,
      text,
      data: result.structuredContent as Record<string, unknown>,
    };
  };
  return { t, ids, admin, uploads, call };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

const ecard = {
  title: "BLS Provider eCard",
  description: "AHA **BLS Provider** eCard, assigned in Atlas.",
  kind: "manual",
  audience: "instructors",
  visible: false,
  price: 2500,
  cost: 1650,
  taxCode: "txcd_10000000",
  categories: ["ecards"],
  images: [{ url: "https://cdn.example.com/bls.png", alt: "BLS eCard" }],
};

async function physicalMaterial(f: Fixture) {
  return await f.t.run(async (ctx) => {
    const material = await ctx.db.insert("registrationMaterials", {
      title: "Pocket mask",
      sku: "MASK-1",
      kind: "physical",
      version: 1,
      archived: false,
      defaultPrice: 1500,
    });
    const course = await ctx.db.insert("registrationCourses", {
      slug: "bls",
      title: "BLS Provider",
      description: "Test",
      delivery: "scheduled",
      publication: "published",
      settings: {
        tuition: 0,
        materials: [
          {
            id: "mask",
            materialId: material,
            title: "Pocket mask",
            policy: "included",
            cents: 0,
          },
        ],
        questions: [],
        outcomes: [],
        emails: [],
        cutoffMinutes: 0,
      },
      enrollmentOpen: true,
      revision: 1,
    });
    return { material, course };
  });
}

async function products(f: Fixture) {
  return await f.t.run((ctx) => ctx.db.query("shopProducts").collect());
}

async function activity(f: Fixture) {
  return await f.t.run((ctx) => ctx.db.query("registrationActivity").collect());
}

beforeEach(() => {
  remote.clear();
  prices.clear();
  remote.set("https://cdn.example.com/bls.png", image);
  remote.set("https://cdn.example.com/bls-back.png", image);
  vi.stubEnv("REGISTRATION_MODE", "test");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_shop");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("shop MCP tools", () => {
  it("creates a staff-delivered instructors-only product with a downloaded image", async () => {
    const f = await setup();
    const created = await f.call("shop_create_product", ecard);
    expect(created.error).toBeUndefined();
    expect(created.data).toMatchObject({
      slug: "bls-provider-ecard",
      kind: "manual",
      audience: "instructors",
      price: { min: 2500, max: 2500 },
      cost: { min: 1650, max: 1650 },
      stock: null,
      visible: false,
      images: 1,
      url: "https://example.test/instructor/shop/bls-provider-ecard",
    });
    const [product] = await products(f);
    expect(product).toMatchObject({
      title: "BLS Provider eCard",
      description: ecard.description,
      kind: "manual",
      instructorsOnly: true,
      active: false,
      taxCode: "txcd_10000000",
      categoryIds: [f.ids.category],
      options: [],
      variants: [{ options: [], cents: 2500, costCents: 1650 }],
    });
    expect(product?.images[0]?.alt).toBe("BLS eCard");
    const stored = await f.t.run(async (ctx) => {
      const blob = await ctx.storage.get(
        product?.images[0]?.storageId as Id<"_storage">
      );
      return blob ? [...new Uint8Array(await blob.arrayBuffer())] : null;
    });
    expect(stored).toEqual([...PNG]);
    expect((await activity(f)).map((row) => row.action)).toContain(
      "shop-product-created"
    );
  });

  it("refuses a repeated create with the same slug instead of duplicating", async () => {
    const f = await setup();
    await f.call("shop_create_product", { ...ecard, images: [] });
    const again = await f.call("shop_create_product", { ...ecard, images: [] });
    expect(again.error).toBe("Another product already uses that URL");
    expect(await products(f)).toHaveLength(1);
  });

  it("lists, reads, and merges updates without losing variant ids", async () => {
    const f = await setup();
    const created = await f.call("shop_create_product", ecard);
    const id = created.data.id as string;
    const [before] = await products(f);
    const listed = await f.call("shop_list_products");
    expect(listed.data.products).toEqual([
      expect.objectContaining({ id, title: ecard.title, images: 1 }),
    ]);
    const updated = await f.call("shop_update_product", {
      id,
      price: 2800,
      visible: true,
      addImages: [{ url: "https://cdn.example.com/bls-back.png" }],
    });
    expect(updated.error).toBeUndefined();
    expect(updated.data).toMatchObject({
      price: { min: 2800, max: 2800 },
      cost: { min: 1650, max: 1650 },
      visible: true,
      images: 2,
    });
    const [after] = await products(f);
    expect(after?.variants[0]?.id).toBe(before?.variants[0]?.id);
    expect(after?.images[0]).toEqual(before?.images[0]);
    expect(after?.images[1]?.alt).toBe(ecard.title);
    expect(after?.description).toBe(ecard.description);
    const read = await f.call("shop_get_product", { id });
    expect(read.data.imageUrls).toHaveLength(2);
    const cleared = await f.call("shop_update_product", { id, cost: null });
    expect(cleared.data.cost).toBeNull();
    expect((await activity(f)).map((row) => row.action)).toContain(
      "shop-product-updated"
    );
  });

  it("sets physical stock to the count on hand and edits variants", async () => {
    const f = await setup();
    const created = await f.call("shop_create_product", {
      title: "Adult manikin",
      kind: "physical",
      visible: true,
      options: [{ name: "Pack", values: ["Single", "Four"] }],
      variants: [
        { options: ["Single"], price: 19_500, stock: 5 },
        { options: ["Four"], price: 70_000, stock: 1 },
      ],
    });
    expect(created.error).toBeUndefined();
    expect(created.data).toMatchObject({
      stock: 6,
      price: { min: 19_500, max: 70_000 },
      url: "https://example.test/shop/adult-manikin",
    });
    const [before] = await products(f);
    const updated = await f.call("shop_update_product", {
      id: created.data.id,
      variants: [
        { options: ["Single"], price: 19_500, stock: 8 },
        { options: ["Four"], price: 72_000, stock: 1 },
      ],
    });
    expect(updated.error).toBeUndefined();
    const [after] = await products(f);
    expect(after?.variants.map((v) => v.id)).toEqual(
      before?.variants.map((v) => v.id)
    );
    expect(after?.variants.map((v) => v.stock)).toEqual([8, 1]);
    const ambiguous = await f.call("shop_update_product", {
      id: created.data.id,
      price: 100,
    });
    expect(ambiguous.error).toContain("several variants");
  });

  it("archives and restores a product", async () => {
    const f = await setup();
    const created = await f.call("shop_create_product", {
      ...ecard,
      images: [],
    });
    const id = created.data.id as string;
    expect(await f.call("shop_archive_product", { id })).toMatchObject({
      data: { id, archived: true },
    });
    expect((await f.call("shop_list_products")).data.products).toEqual([]);
    expect(
      (await f.call("shop_list_products", { archived: true })).data.products
    ).toHaveLength(1);
    await f.call("shop_archive_product", { id, archived: false });
    const [product] = await products(f);
    expect(product?.archived).toBe(false);
    expect((await activity(f)).map((row) => row.action)).toEqual(
      expect.arrayContaining(["shop-product-archived", "shop-product-restored"])
    );
  });

  it("rejects unsafe or oversized images before storing anything", async () => {
    const f = await setup();
    remote.set("https://cdn.example.com/redirect.png", () =>
      Response.redirect("https://localhost/secret.png", 302)
    );
    remote.set(
      "https://cdn.example.com/logo.svg",
      () =>
        new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } })
    );
    remote.set(
      "https://cdn.example.com/huge.png",
      () =>
        new Response(new Uint8Array(10 * 1024 * 1024 + 1), {
          headers: { "content-type": "image/png" },
        })
    );
    const cases = [
      ["http://cdn.example.com/bls.png", "must use https"],
      ["https://127.0.0.1/bls.png", "public host name"],
      ["https://cdn.example.com/redirect.png", "public host name"],
      ["https://cdn.example.com/logo.svg", "is not a JPEG"],
      ["https://cdn.example.com/huge.png", "larger than 10 MB"],
      ["https://cdn.example.com/gone.png", "returned 404"],
    ] as const;
    for (const [url, message] of cases) {
      // biome-ignore lint/performance/noAwaitInLoops: each case checks nothing was stored
      const result = await f.call("shop_create_product", {
        ...ecard,
        images: [{ url: "https://cdn.example.com/bls.png" }, { url }],
      });
      expect(result.error).toContain(message);
    }
    expect(f.uploads).toEqual([]);
    expect(await products(f)).toEqual([]);
  });

  it("only connects to public addresses", async () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
    ]) {
      expect(publicAddress(address), address).toBe(false);
    }
    expect(publicAddress("93.184.215.14")).toBe(true);
    expect(publicAddress("2606:4700::6810:84e5")).toBe(true);
    const error = await new Promise<Error | null>((resolve) => {
      publicLookup("localhost", { all: true }, (lookupError) =>
        resolve(lookupError)
      );
    });
    expect(error?.message).toBe("localhost resolves to a private address");
  });

  it("removes uploaded images when the save fails", async () => {
    const f = await setup();
    await f.call("shop_create_product", ecard);
    const files = () =>
      f.t.run(
        async (ctx) => (await ctx.db.system.query("_storage").collect()).length
      );
    expect(await files()).toBe(1);
    const again = await f.call("shop_create_product", ecard);
    expect(again.error).toBe("Another product already uses that URL");
    expect(f.uploads).toHaveLength(2);
    expect(await files()).toBe(1);
    const [product] = await products(f);
    const broken = await f.call("shop_update_product", {
      id: product?._id,
      addImages: [{ url: "https://cdn.example.com/bls-back.png" }],
      variants: [{ price: 100, image: 5 }],
    });
    expect(broken.error).toBe("A variant points at a missing image");
    expect(await files()).toBe(1);
  });

  it("rejects variants that use values their options do not list", async () => {
    const f = await setup();
    const created = await f.call("shop_create_product", {
      title: "Pocket mask",
      kind: "physical",
      visible: true,
      options: [{ name: "Size", values: ["Small", "Large"] }],
      variants: [
        { options: ["Small"], price: 900 },
        { options: ["Large"], price: 1100 },
      ],
    });
    const renamed = await f.call("shop_update_product", {
      id: created.data.id,
      options: [{ name: "Size", values: ["Medium", "Large"] }],
    });
    expect(renamed.error).toBe(
      "Each variant must use one of its option's values"
    );
    const [product] = await products(f);
    expect(product?.options[0]?.values).toEqual(["Small", "Large"]);
  });

  it("validates the product before downloading images", async () => {
    const f = await setup();
    const unknown = await f.call("shop_create_product", {
      ...ecard,
      categories: ["missing"],
    });
    expect(unknown.error).toBe(
      'Unknown category "missing". Categories: ecards'
    );
    const both = await f.call("shop_create_product", {
      ...ecard,
      variants: [{ price: 100 }],
    });
    expect(both.error).toContain("not both");
    expect(f.uploads).toEqual([]);
  });

  it("lists legacy eCard rows with their Stripe prices", async () => {
    const f = await setup();
    const empty = await f.call("legacy_ecard_products");
    expect(empty.text).toContain("The legacy products table is empty");
    await f.t.run(async (ctx) => {
      await ctx.db.insert("products", {
        name: "BLS eCard",
        description: "BLS Provider eCard",
        imageUrls: "/images/bls.png, /images/bls-back.png",
        type: "ecard",
        requiresInstructor: true,
        stripePriceId: "price_bls",
      });
      await ctx.db.insert("products", {
        name: "Heartsaver eCard",
        type: "ecard",
        requiresInstructor: true,
        stripePriceId: "price_gone",
      });
    });
    prices.set("price_bls", {
      unit_amount: 2500,
      currency: "usd",
      active: true,
      product: { name: "BLS eCard", active: true, images: [] },
    });
    const listed = await f.call("legacy_ecard_products");
    expect(listed.error).toBeUndefined();
    expect(listed.data).toMatchObject({
      total: 2,
      products: [
        {
          name: "BLS eCard",
          imageUrls: ["/images/bls.png", "/images/bls-back.png"],
          stripePriceId: "price_bls",
          price: { cents: 2500, currency: "usd", active: true },
        },
        {
          name: "Heartsaver eCard",
          price: { error: "No such price: 'price_gone'" },
        },
      ],
    });
    expect(
      await f.t.run((ctx) => ctx.db.query("products").collect())
    ).toHaveLength(2);
  });

  it("lists physical materials with their courses and converts one into an inventory item", async () => {
    const f = await setup();
    const { material, course } = await physicalMaterial(f);
    const listed = await f.call("inventory_list");
    expect(listed.error).toBeUndefined();
    expect(listed.data.materials).toEqual([
      expect.objectContaining({
        id: material,
        title: "Pocket mask",
        courses: [{ id: course, title: "BLS Provider", policy: "included" }],
      }),
    ]);
    expect(
      (listed.data.materials as { linked?: unknown }[])[0]?.linked
    ).toBeUndefined();
    const converted = await f.call("inventory_convert_material", {
      materialId: material,
      startingCount: 12,
      cost: 350,
    });
    expect(converted.error).toBeUndefined();
    const [product] = await products(f);
    expect(product).toMatchObject({ kind: "physical", active: false });
    expect(product?.variants[0]).toMatchObject({ stock: 12, costCents: 350 });
    expect(converted.data.productId).toBe(product?._id);
    const after = await f.call("inventory_list");
    expect(after.data.items).toEqual([
      expect.objectContaining({
        productId: product?._id,
        available: 12,
        materialIds: [material],
      }),
    ]);
    const recorded = await f.call("inventory_record", {
      productId: product?._id,
      kind: "received",
      delta: 3,
    });
    expect(recorded.error).toBeUndefined();
    expect((await products(f))[0]?.variants[0]?.stock).toBe(15);
  });

  it("creates a stock-only item, packs it with another, and clears it", async () => {
    const f = await setup();
    const { material } = await physicalMaterial(f);
    const converted = await f.call("inventory_convert_material", {
      materialId: material,
      startingCount: 5,
    });
    const created = await f.call("inventory_create_item", {
      title: "3-inch binder",
      sku: "BIND-3",
      cost: 425,
      startingCount: 7,
      lowStock: 4,
    });
    expect(created.error).toBeUndefined();
    const { productId: main } = converted.data;
    const { productId: binder } = created.data;
    const set = await f.call("inventory_set_parts", {
      productId: main,
      parts: [{ productId: binder, quantity: 2 }],
    });
    expect(set.error).toBeUndefined();
    const listed = await f.call("inventory_list");
    expect(listed.data.items).toEqual([
      expect.objectContaining({
        productId: main,
        parts: [
          expect.objectContaining({
            productId: binder,
            title: "3-inch binder",
            quantity: 2,
            available: 7,
          }),
        ],
        completeSets: 3,
        limitedBy: ["3-inch binder"],
      }),
      expect.objectContaining({
        productId: binder,
        listed: false,
        available: 7,
        lowStock: 4,
        costCents: 425,
      }),
    ]);
    const nested = await f.call("inventory_set_parts", {
      productId: binder,
      parts: [{ productId: main, quantity: 1 }],
    });
    expect(nested.error).toContain("can't have parts of its own");
    const cleared = await f.call("inventory_set_parts", {
      productId: main,
      parts: [],
    });
    expect(cleared.error).toBeUndefined();
    const after = await f.call("inventory_list");
    expect((after.data.items as { parts: unknown[] }[])[0]?.parts).toEqual([]);
  });

  it("sets and clears the low-stock alert on an existing item", async () => {
    const f = await setup();
    const created = await f.call("inventory_create_item", {
      title: "3-inch binder",
      startingCount: 8,
    });
    const { productId } = created.data;
    const level = async () => {
      const listed = await f.call("inventory_list");
      return (listed.data.items as { lowStock: number | null }[])[0]?.lowStock;
    };
    expect(await level()).toBeNull();
    const set = await f.call("inventory_set_low_stock", {
      productId,
      lowStock: 4,
    });
    expect(set.error).toBeUndefined();
    expect(await level()).toBe(4);
    const zero = await f.call("inventory_set_low_stock", {
      productId,
      lowStock: 0,
    });
    expect(zero.error).toBeUndefined();
    expect(await level()).toBe(0);
    for (const lowStock of [-1, 1.5, undefined]) {
      // biome-ignore lint/performance/noAwaitInLoops: each case checks nothing was saved
      const invalid = await f.call("inventory_set_low_stock", {
        productId,
        lowStock,
      });
      expect(invalid.error).toContain("lowStock");
      expect(await level()).toBe(0);
    }
    const cleared = await f.call("inventory_set_low_stock", {
      productId,
      lowStock: null,
    });
    expect(cleared.error).toBeUndefined();
    expect(await level()).toBeNull();
    const [product] = await products(f);
    expect(product?.variants[0]?.lowStock).toBeUndefined();
    expect(product?.variants[0]?.stock).toBe(8);
    expect(
      (await activity(f)).filter(
        (row) => row.action === "inventory-low-stock-set"
      )
    ).toHaveLength(3);
  });

  it("needs a variantId to set the alert on a product with several variants", async () => {
    const f = await setup();
    const created = await f.call("shop_create_product", {
      title: "Adult manikin",
      kind: "physical",
      visible: true,
      options: [{ name: "Pack", values: ["Single", "Four"] }],
      variants: [
        { options: ["Single"], price: 19_500, stock: 5 },
        { options: ["Four"], price: 70_000, stock: 1 },
      ],
    });
    const productId = created.data.id;
    const ambiguous = await f.call("inventory_set_low_stock", {
      productId,
      lowStock: 2,
    });
    expect(ambiguous.error).toContain("several variants; pass variantId");
    const levels = async () =>
      (await products(f))[0]?.variants.map((variant) => variant.lowStock);
    expect(await levels()).toEqual([undefined, undefined]);
    const [product] = await products(f);
    const set = await f.call("inventory_set_low_stock", {
      productId,
      variantId: product?.variants[1]?.id,
      lowStock: 2,
    });
    expect(set.error).toBeUndefined();
    expect(await levels()).toEqual([undefined, 2]);
  });

  it("links a material to an existing physical product with a starting count", async () => {
    const f = await setup();
    const { material } = await physicalMaterial(f);
    const created = await f.call("shop_create_product", {
      title: "CPR Pocket Mask",
      kind: "physical",
      price: 1500,
      visible: true,
    });
    expect(created.error).toBeUndefined();
    const [product] = await products(f);
    const missing = await f.call("inventory_link_material", {
      materialId: material,
      productId: product?._id,
    });
    expect(missing.error).toContain("how many are in storage");
    const linked = await f.call("inventory_link_material", {
      materialId: material,
      productId: product?._id,
      startingCount: 4,
    });
    expect(linked.error).toBeUndefined();
    const after = await f.call("inventory_list");
    expect(
      (after.data.materials as { linked?: { productId: string } }[])[0]?.linked
        ?.productId
    ).toBe(product?._id);
    expect((await products(f))[0]?.variants[0]?.stock).toBe(4);
  });

  it("keeps the legacy catalog and product saves admin-only", async () => {
    const f = await setup();
    const instructor = f.t.withIdentity({
      subject: `${f.ids.staffer}|session`,
    });
    await expect(
      instructor.action(api.shopLegacy.ecardProducts, {})
    ).rejects.toThrow();
    await expect(
      instructor.mutation(api.shopAdmin.uploadUrl, {})
    ).rejects.toThrow();
  });
});
