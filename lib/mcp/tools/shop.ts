import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { z } from "zod";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { priceRange, slugify } from "@/shared/shop/domain";
import {
  DESTRUCTIVE,
  type McpContext,
  ok,
  READ,
  run,
  UPSERT,
} from "../context";
import { discardImages, MAX_IMAGES, storeImages } from "../images";
import { id } from "../shapes";

type AdminProduct = NonNullable<
  FunctionReturnType<typeof api.shopAdmin.productDetail>
>;
type SaveArgs = FunctionArgs<typeof api.shopAdmin.saveProduct>;
type Variant = SaveArgs["variants"][number];

const kind = z
  .enum(["physical", "keycode", "file", "manual"])
  .describe(
    "physical: shipped goods, optional stock per variant; keycode: a course material from Materials (shared keycode pool, PDF, or link), requires materialId; file: a downloadable file link, requires fileUrl; manual: delivered by staff by hand after payment, such as AHA eCards"
  );
const audience = z
  .enum(["everyone", "instructors"])
  .describe(
    "instructors: hidden from the public shop; only signed-in instructors and aligned instructors see and buy it at /instructor/shop"
  );
const cents = z.number().int().min(1).describe("Price in cents");
const cost = z
  .number()
  .int()
  .min(0)
  .describe("Our cost per unit in cents. Admin-only; never shown to buyers");
const stock = z
  .number()
  .int()
  .min(0)
  .describe("Units on hand; physical products only. Omit to not track stock");
const imageInput = z.object({
  url: z
    .string()
    .url()
    .describe(
      "Public https URL of a JPEG, PNG, WebP, GIF, or AVIF image up to 10 MB"
    ),
  alt: z
    .string()
    .max(300)
    .optional()
    .describe("Alt text; defaults to the product title"),
});
const images = z.array(imageInput).max(MAX_IMAGES);
const option = z.object({
  name: z.string().trim().min(1),
  values: z.array(z.string().trim().min(1)).min(1),
});
const variant = z.object({
  id: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "Keep existing ids when editing; a variant without one reuses the id of the existing variant with the same options"
    ),
  options: z
    .array(z.string().trim().min(1))
    .max(3)
    .default([])
    .describe("One value per product option, in option order"),
  price: cents,
  cost: cost.optional(),
  stock: stock.optional(),
  sku: z.string().trim().max(100).optional(),
  image: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Index into the product's images shown for this variant"),
});
type VariantInput = z.infer<typeof variant>;

const categories = z
  .array(z.string().min(1))
  .describe("Category ids or slugs; [] removes every category");
const taxCode = z
  .string()
  .describe(
    "Stripe tax code, e.g. txcd_99999999 for goods or txcd_10000000 for digital goods"
  );
const description = z
  .string()
  .max(20_000)
  .describe("Markdown or plain text shown on the product page");

/** Shared single-variant shorthand: a product without options has one price. */
const simplePrice = {
  price: cents
    .optional()
    .describe(
      "Price in cents for a product without options. Use variants for several prices"
    ),
  cost: cost.nullable().optional(),
  stock: stock.nullable().optional(),
  sku: z.string().trim().max(100).nullable().optional(),
};

function newVariantId() {
  return `v-${crypto.randomUUID().slice(0, 8)}`;
}

function toVariants(
  input: VariantInput[],
  existing: Variant[] = []
): Variant[] {
  return input.map((item) => {
    const match = existing.find((old) =>
      item.id
        ? old.id === item.id
        : old.options.join("\u0000") === item.options.join("\u0000")
    );
    return {
      id: item.id ?? match?.id ?? newVariantId(),
      options: item.options,
      cents: item.price,
      costCents: item.cost,
      stock: item.stock,
      sku: item.sku || undefined,
      image: item.image,
      shopifyId: match?.shopifyId,
    };
  });
}

type SimplePrice = {
  price?: number;
  cost?: number | null;
  stock?: number | null;
  sku?: string | null;
};

function hasSimplePrice(args: SimplePrice) {
  return [args.price, args.cost, args.stock, args.sku].some(
    (value) => value !== undefined
  );
}

/** Applies the single-price shorthand to a product's only variant. */
function patchSingleVariant(base: Variant, args: SimplePrice): Variant {
  return {
    ...base,
    cents: args.price ?? base.cents,
    costCents:
      args.cost === undefined ? base.costCents : (args.cost ?? undefined),
    stock: args.stock === undefined ? base.stock : (args.stock ?? undefined),
    sku: args.sku === undefined ? base.sku : args.sku || undefined,
  };
}

async function resolveCategories(ctx: McpContext, refs: string[]) {
  if (!refs.length) {
    return [];
  }
  const known = await ctx.convex.query(api.shopAdmin.categories, {});
  return refs.map((ref) => {
    const found = known.find((c) => c._id === ref || c.slug === ref);
    if (!found) {
      throw new Error(
        `Unknown category "${ref}". Categories: ${known.map((c) => c.slug).join(", ") || "none"}`
      );
    }
    return found._id;
  });
}

function fileFor(
  url: string | undefined,
  name: string | undefined,
  title: string
) {
  return url ? { url, name: name?.trim() || title } : undefined;
}

function productUrl(ctx: McpContext, product: AdminProduct) {
  const path = product.instructorsOnly ? "instructor/shop" : "shop";
  return `${ctx.siteUrl}/${path}/${product.slug}`;
}

function summarize(ctx: McpContext, product: AdminProduct) {
  const costs = product.variants.flatMap((v) =>
    v.costCents === undefined ? [] : [{ cents: v.costCents }]
  );
  const tracked = product.variants.filter((v) => v.stock !== undefined);
  return {
    id: product._id,
    slug: product.slug,
    title: product.title,
    kind: product.kind,
    audience: product.instructorsOnly ? "instructors" : "everyone",
    price: priceRange(product.variants),
    cost: costs.length ? priceRange(costs) : null,
    stock: tracked.length
      ? tracked.reduce((sum, v) => sum + (v.stock ?? 0), 0)
      : null,
    visible: product.active,
    archived: product.archived,
    variants: product.variants.length,
    images: product.images.length,
    material: product.materialId
      ? {
          id: product.materialId,
          title: product.poolTitle ?? null,
          available: product.poolAvailable ?? null,
        }
      : null,
    url: productUrl(ctx, product),
  };
}

async function readProduct(ctx: McpContext, productId: string) {
  const product = await ctx.convex.query(api.shopAdmin.productDetail, {
    id: productId as Id<"shopProducts">,
  });
  if (!product) {
    throw new Error("Product not found");
  }
  return product;
}

async function saved(ctx: McpContext, productId: Id<"shopProducts">) {
  const product = await readProduct(ctx, productId);
  return { ...summarize(ctx, product), taxCode: product.taxCode ?? null };
}

const createShape = {
  title: z.string().trim().min(1).max(200),
  slug: z
    .string()
    .optional()
    .describe(
      "URL slug (lowercase letters, numbers, dashes); defaults to the title. A retry with the same slug fails instead of creating a duplicate"
    ),
  description: description.default(""),
  kind,
  audience: audience.default("everyone"),
  visible: z
    .boolean()
    .describe("Shown in the shop; false keeps it as a hidden draft"),
  ...simplePrice,
  options: z
    .array(option)
    .max(3)
    .default([])
    .describe("Option names and values, e.g. Size: Small, Large"),
  variants: z
    .array(variant)
    .min(1)
    .max(100)
    .optional()
    .describe(
      "One entry per option combination; replaces price/cost/stock/sku"
    ),
  taxCode: taxCode.optional(),
  categories: categories.default([]),
  materialId: id
    .optional()
    .describe("registrationMaterials id; required for keycode products"),
  fileUrl: z
    .string()
    .url()
    .optional()
    .describe("https link buyers receive; required for file products"),
  fileName: z.string().optional(),
  images: images
    .default([])
    .describe(
      "Images downloaded into storage, in display order. The first is the cover"
    ),
};
type CreateArgs = z.infer<z.ZodObject<typeof createShape>>;

function createVariants(args: CreateArgs) {
  if (args.variants) {
    if (hasSimplePrice(args)) {
      throw new Error("Send either variants or price/cost/stock/sku, not both");
    }
    return toVariants(args.variants);
  }
  if (args.price === undefined) {
    throw new Error("Give a price, or variants with a price each");
  }
  if (args.options.length) {
    throw new Error("Products with options need variants");
  }
  return [
    patchSingleVariant(
      { id: newVariantId(), options: [], cents: args.price },
      args
    ),
  ];
}

const updateShape = {
  id: id.describe("shopProducts id"),
  title: z.string().trim().min(1).max(200).optional(),
  slug: z.string().optional(),
  description: description.optional(),
  kind: kind.optional(),
  audience: audience.optional(),
  visible: z.boolean().optional(),
  ...simplePrice,
  options: z.array(option).max(3).optional(),
  variants: z
    .array(variant)
    .min(1)
    .max(100)
    .optional()
    .describe(
      "Replaces every variant. Variants left out are removed; keep ids for the rest"
    ),
  taxCode: taxCode.nullable().optional(),
  categories: categories.optional(),
  materialId: id.nullable().optional(),
  fileUrl: z.string().url().nullable().optional(),
  fileName: z.string().optional(),
  images: images
    .optional()
    .describe("Replaces every image with these downloads"),
  addImages: images
    .optional()
    .describe("Downloads these and appends them after the current images"),
};
type UpdateArgs = z.infer<z.ZodObject<typeof updateShape>>;

function updateVariants(product: AdminProduct, args: UpdateArgs) {
  if (args.variants) {
    if (hasSimplePrice(args)) {
      throw new Error("Send either variants or price/cost/stock/sku, not both");
    }
    return toVariants(args.variants, product.variants);
  }
  if (!hasSimplePrice(args)) {
    return product.variants;
  }
  const [only, ...rest] = product.variants;
  if (!only || rest.length) {
    throw new Error(
      "This product has several variants; send variants instead of price/cost/stock/sku"
    );
  }
  return [patchSingleVariant(only, args)];
}

async function updateImages(
  ctx: McpContext,
  product: AdminProduct,
  args: UpdateArgs,
  title: string
) {
  if (args.images && args.addImages) {
    throw new Error("Send either images or addImages, not both");
  }
  if (args.images) {
    return await storeImages(ctx, args.images, title);
  }
  const current = product.images.map(({ storageId, alt, source }) => ({
    storageId,
    alt,
    source,
  }));
  if (!args.addImages?.length) {
    return current;
  }
  return [...current, ...(await storeImages(ctx, args.addImages, title))];
}

function updateFile(product: AdminProduct, args: UpdateArgs, title: string) {
  if (args.fileUrl === null) {
    return;
  }
  if (args.fileUrl !== undefined) {
    return fileFor(args.fileUrl, args.fileName, title);
  }
  if (product.file && args.fileName) {
    return { ...product.file, name: args.fileName };
  }
  return product.file;
}

async function updateInput(
  ctx: McpContext,
  product: AdminProduct,
  args: UpdateArgs
): Promise<SaveArgs> {
  const title = args.title ?? product.title;
  const variants = updateVariants(product, args);
  const categoryIds = args.categories
    ? await resolveCategories(ctx, args.categories)
    : product.categoryIds;
  return {
    id: product._id,
    title,
    slug: args.slug ?? product.slug,
    description: args.description ?? product.description,
    kind: args.kind ?? product.kind,
    images: await updateImages(ctx, product, args, title),
    options: args.options ?? product.options,
    variants,
    taxCode:
      args.taxCode === undefined
        ? product.taxCode
        : (args.taxCode ?? undefined),
    active: args.visible ?? product.active,
    categoryIds,
    instructorsOnly:
      args.audience === undefined
        ? product.instructorsOnly
        : args.audience === "instructors",
    materialId: (args.materialId === undefined
      ? product.materialId
      : (args.materialId ?? undefined)) as
      | Id<"registrationMaterials">
      | undefined,
    file: updateFile(product, args, title),
    stockSeen: product.variants.flatMap((v) =>
      v.stock === undefined ? [] : [{ id: v.id, stock: v.stock }]
    ),
  };
}

/** Saves through the editor's mutation and removes this call's new uploads if the save fails. */
async function save(ctx: McpContext, input: SaveArgs, kept: string[] = []) {
  try {
    return await ctx.convex.mutation(api.shopAdmin.saveProduct, input);
  } catch (error) {
    await discardImages(
      ctx,
      input.images
        .map((image) => image.storageId)
        .filter((storageId) => !kept.includes(storageId))
    );
    throw error;
  }
}

function registerReadTools(server: McpServer, ctx: McpContext) {
  server.registerTool(
    "shop_list_products",
    {
      title: "List shop products",
      description:
        "Shop products in display order with kind, audience (everyone or instructors), price range and our cost in cents, tracked stock (null when untracked), visibility, image count, and the linked course material with its codes left. Pass archived=true for archived products.",
      inputSchema: { archived: z.boolean().default(false) },
      annotations: READ,
    },
    (args) =>
      run(async () => {
        const products = await ctx.convex.query(api.shopAdmin.products, {
          archived: args.archived,
        });
        return ok({ products: products.map((p) => summarize(ctx, p)) });
      })
  );

  server.registerTool(
    "shop_get_product",
    {
      title: "Get shop product",
      description:
        "One shop product in full: description, options, every variant with price, our cost, stock and SKU, images with URLs, categories, tax code, linked material, and file link.",
      inputSchema: { id: id.describe("shopProducts id") },
      annotations: READ,
    },
    (args) =>
      run(async () => {
        const product = await readProduct(ctx, args.id);
        return ok({ ...product, url: productUrl(ctx, product) });
      })
  );

  server.registerTool(
    "legacy_ecard_products",
    {
      title: "List legacy eCard catalog",
      description:
        "Read-only. Rows still in the retired products table (the old /ecards catalog, retired in #156): name, description, type, instructor-only flag, image URLs, and Stripe price ID, with the price, currency and active flag read back from that Stripe price. Use it to recreate the eCards as shop products; it changes nothing.",
      inputSchema: {},
      annotations: { ...READ, openWorldHint: true },
    },
    () =>
      run(async () => {
        const result = await ctx.convex.action(
          api.shopLegacy.ecardProducts,
          {}
        );
        return ok(
          result,
          result.total
            ? undefined
            : "The legacy products table is empty; there is nothing to copy."
        );
      })
  );
}

function registerWriteTools(server: McpServer, ctx: McpContext) {
  server.registerTool(
    "shop_create_product",
    {
      title: "Create shop product",
      description:
        "Creates a shop product through the same save the product editor uses. Give price (and optionally cost, stock, sku) for one price, or options plus variants. Images are downloaded from https URLs into storage. The slug defaults to the title, and a repeated call with the same slug fails instead of creating a duplicate. Audited under the token's administrator.",
      inputSchema: createShape,
      annotations: UPSERT,
    },
    (args) =>
      run(async () => {
        const variants = createVariants(args);
        const categoryIds = await resolveCategories(ctx, args.categories);
        const stored = await storeImages(ctx, args.images, args.title);
        const created = await save(ctx, {
          title: args.title,
          slug: args.slug ?? slugify(args.title),
          description: args.description,
          kind: args.kind,
          images: stored,
          options: args.options,
          variants,
          taxCode: args.taxCode,
          active: args.visible,
          categoryIds,
          instructorsOnly: args.audience === "instructors",
          materialId: args.materialId as
            | Id<"registrationMaterials">
            | undefined,
          file: fileFor(args.fileUrl, args.fileName, args.title),
        });
        return ok(await saved(ctx, created), "Product created");
      })
  );

  server.registerTool(
    "shop_update_product",
    {
      title: "Update shop product",
      description:
        "Merges fields into a shop product; omitted fields keep their value and null clears an optional one. price/cost/stock/sku edit a product with a single variant; variants replaces them all. Stock is the new count on hand. images replaces every image and addImages appends; both download from https URLs. Audited under the token's administrator.",
      inputSchema: updateShape,
      annotations: UPSERT,
    },
    (args) =>
      run(async () => {
        const product = await readProduct(ctx, args.id);
        const input = await updateInput(ctx, product, args);
        await save(
          ctx,
          input,
          product.images.map((image) => image.storageId)
        );
        return ok(await saved(ctx, product._id), "Product updated");
      })
  );

  server.registerTool(
    "shop_archive_product",
    {
      title: "Archive shop product",
      description:
        "Archives a shop product, removing it from the shop and the product list while past orders keep it. archived=false restores it. Audited under the token's administrator.",
      inputSchema: {
        id: id.describe("shopProducts id"),
        archived: z.boolean().default(true),
      },
      annotations: { ...DESTRUCTIVE, idempotentHint: true },
    },
    (args) =>
      run(async () => {
        await ctx.convex.mutation(api.shopAdmin.archiveProduct, {
          id: args.id as Id<"shopProducts">,
          archived: args.archived,
        });
        return ok(
          { id: args.id, archived: args.archived },
          args.archived ? "Product archived" : "Product restored"
        );
      })
  );
}

export function registerShopTools(server: McpServer, ctx: McpContext) {
  registerReadTools(server, ctx);
  registerWriteTools(server, ctx);
}
