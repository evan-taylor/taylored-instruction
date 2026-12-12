"use client";
import {
  IconAddImage,
  IconArrowLeft,
  IconArrowOutOfBox,
  IconArrowRight,
  IconChainLink2,
  IconCrossMedium,
  IconFileText,
  IconPlusLarge,
  IconTrashCan,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type * as React from "react";
import { useRef, useState } from "react";
import { KIND_LABELS } from "@/components/admin/shop-format";
import { errorText } from "@/components/registration/errors";
import { Button } from "@/components/ui/Button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  MoneyInput,
  Select,
  TextArea,
  TextInput,
  Toggle,
} from "@/components/ui/field";
import {
  EmptyState,
  PageHeader,
  ResultNotice,
  Skeleton,
} from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { TaxCodeSelect } from "@/components/ui/tax-code-select";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { formatMoney, parseDollars } from "@/shared/registration/domain";
import { EmailBody } from "@/shared/registration/email-body";
import { slugify, variantTitle } from "@/shared/shop/domain";
import type { ProductKind } from "@/shared/shop/validators";

type Product = NonNullable<
  FunctionReturnType<typeof api.shopAdmin.productDetail>
>;
type ImageDraft = {
  storageId: Id<"_storage">;
  alt: string;
  source?: string;
  url: string;
};
type OptionDraft = { key: string; name: string; values: string };
type VariantDraft = {
  id: string;
  options: string[];
  cents: number;
  /** What we pay per unit, in dollars; blank when unknown. Admin-only. */
  cost: string;
  sku: string;
  stock: string;
  /** Stock the editor last loaded or saved; edits apply as a change from it. */
  stockSeen?: number;
  image?: number;
  shopifyId?: string;
};
type Draft = {
  title: string;
  slug: string;
  slugEdited: boolean;
  description: string;
  kind: ProductKind;
  images: ImageDraft[];
  options: OptionDraft[];
  variants: VariantDraft[];
  taxCode: string;
  active: boolean;
  instructorsOnly: boolean;
  categoryIds: Id<"shopCategories">[];
  materialId?: Id<"registrationMaterials">;
  fileMode: "upload" | "link";
  file: { storageId?: Id<"_storage">; name: string; url: string };
};

const MAX_OPTIONS = 3;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const FORM_ID = "shop-product-form";
const WHOLE_NUMBER = /^-?\d+$/u;

const KIND_HINTS: Record<ProductKind, string> = {
  physical:
    "Shipped to the buyer. Shipping is charged to their card after you order from the distributor.",
  keycode:
    "Sold from a registration material: each unit sends a code from the shared keycode pool, or the material's PDF or link, as soon as the order is paid.",
  file: "Buyers get a download or link in their receipt and account.",
  manual:
    "Staff deliver it by hand after payment, like AHA eCards. We email you to deliver it and the buyer when it's done.",
};

const newKey = () => crypto.randomUUID().slice(0, 8);

function parseValues(text: string) {
  return [
    ...new Set(
      text
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean)
    ),
  ];
}

function combinations(lists: string[][]) {
  return lists.reduce<string[][]>(
    (combos, values) =>
      combos.flatMap((combo) => values.map((value) => [...combo, value])),
    [[]]
  );
}

/**
 * Carries a renamed option value over to the variants that used it, so they
 * keep their price, SKU, and stock. A rename is a value replaced in place.
 */
function renameValues(
  before: OptionDraft[],
  after: OptionDraft[],
  variants: VariantDraft[]
) {
  if (
    before.length !== after.length ||
    before.some((option, index) => option.key !== after[index]?.key)
  ) {
    return variants;
  }
  const renames = before.map((option, index) => {
    const old = parseValues(option.values);
    const next = parseValues(after[index]?.values ?? "");
    const map = new Map<string, string>();
    for (const [position, value] of old.entries()) {
      const renamed = next[position];
      if (renamed && !next.includes(value) && !old.includes(renamed)) {
        map.set(value, renamed);
      }
    }
    return map;
  });
  return variants.map((variant) => ({
    ...variant,
    options: variant.options.map(
      (value, index) => renames[index]?.get(value) ?? value
    ),
  }));
}

/** Rebuilds the variant grid from the options, keeping prices, SKUs, and stock. */
function syncVariants(options: OptionDraft[], variants: VariantDraft[]) {
  const lists = options.map((option) => {
    const values = parseValues(option.values);
    return values.length ? values : [""];
  });
  const claimed = new Set<string>();
  const fallbackCents = variants.at(0)?.cents ?? 0;
  return combinations(lists).map((combo): VariantDraft => {
    const key = combo.join("\u0000");
    const exact = variants.find((v) => v.options.join("\u0000") === key);
    const similar =
      exact ??
      variants.find(
        (v) =>
          !claimed.has(v.id) &&
          v.options.every(
            (value, index) => index >= combo.length || value === combo[index]
          )
      );
    if (similar && !claimed.has(similar.id)) {
      claimed.add(similar.id);
      return { ...similar, options: combo };
    }
    return {
      id: `v-${newKey()}`,
      options: combo,
      cents: similar?.cents ?? fallbackCents,
      cost: similar?.cost ?? "",
      sku: "",
      stock: "",
      image: similar?.image,
    };
  });
}

function remapImages(
  variants: VariantDraft[],
  mapping: (index: number) => number | undefined
) {
  return variants.map((variant) => ({
    ...variant,
    image: variant.image === undefined ? undefined : mapping(variant.image),
  }));
}

function emptyDraft(): Draft {
  return {
    title: "",
    slug: "",
    slugEdited: false,
    description: "",
    kind: "physical",
    images: [],
    options: [],
    variants: [
      {
        id: `v-${newKey()}`,
        options: [],
        cents: 0,
        cost: "",
        sku: "",
        stock: "",
      },
    ],
    taxCode: "",
    active: true,
    instructorsOnly: false,
    categoryIds: [],
    fileMode: "upload",
    file: { name: "", url: "" },
  };
}

function draftFrom(product: Product): Draft {
  return {
    title: product.title,
    slug: product.slug,
    slugEdited: true,
    description: product.description,
    kind: product.kind,
    images: product.images.map((image, index) => ({
      ...image,
      url: product.imageUrls[index] ?? "",
    })),
    options: product.options.map((option) => ({
      key: newKey(),
      name: option.name,
      values: option.values.join(", "),
    })),
    variants: product.variants.map((variant) => ({
      ...variant,
      cost:
        variant.costCents === undefined
          ? ""
          : (variant.costCents / 100).toFixed(2),
      sku: variant.sku ?? "",
      stock: variant.stock === undefined ? "" : String(variant.stock),
      stockSeen: variant.stock,
    })),
    taxCode: product.taxCode ?? "",
    active: product.active,
    instructorsOnly: product.instructorsOnly,
    categoryIds: product.categoryIds,
    materialId: product.materialId,
    fileMode: product.file?.url ? "link" : "upload",
    file: {
      storageId: product.file?.storageId,
      name: product.file?.name ?? "",
      url: product.file?.url ?? "",
    },
  };
}

function fileInput(draft: Draft) {
  if (draft.kind !== "file") {
    return;
  }
  if (draft.fileMode === "link") {
    const url = draft.file.url.trim();
    return url ? { url, name: draft.file.name.trim() || url } : undefined;
  }
  return draft.file.storageId
    ? { storageId: draft.file.storageId, name: draft.file.name.trim() }
    : undefined;
}

function stockOf(draft: Draft, variant: VariantDraft) {
  return draft.kind === "physical" && variant.stock.trim()
    ? Number(variant.stock)
    : undefined;
}

function toInput(draft: Draft) {
  return {
    title: draft.title,
    slug: draft.slug.trim(),
    description: draft.description,
    kind: draft.kind,
    images: draft.images.map(({ storageId, alt, source }) => ({
      storageId,
      alt,
      source,
    })),
    options: draft.options.map((option) => ({
      name: option.name.trim(),
      values: parseValues(option.values),
    })),
    variants: draft.variants.map((variant) => ({
      id: variant.id,
      options: variant.options,
      cents: variant.cents,
      costCents: variant.cost.trim() ? parseDollars(variant.cost) : undefined,
      sku: variant.sku.trim() || undefined,
      stock: stockOf(draft, variant),
      image: variant.image,
      shopifyId: variant.shopifyId,
    })),
    taxCode: draft.taxCode.trim() || undefined,
    active: draft.active,
    instructorsOnly: draft.instructorsOnly,
    categoryIds: draft.categoryIds,
    materialId: draft.kind === "keycode" ? draft.materialId : undefined,
    file: fileInput(draft),
    stockSeen: draft.variants.flatMap(({ id, stockSeen }) =>
      stockSeen === undefined ? [] : [{ id, stock: stockSeen }]
    ),
  };
}

function validCost(text: string) {
  try {
    parseDollars(text);
    return true;
  } catch {
    return false;
  }
}

/** Problems the server would reject, caught before the round trip. */
function problem(draft: Draft) {
  if (
    draft.options.some((o) => !(o.name.trim() && parseValues(o.values).length))
  ) {
    return "Give each option a name and at least one value, or remove it.";
  }
  if (draft.variants.some((v) => v.cents <= 0)) {
    return "Every price must be more than $0.00.";
  }
  if (draft.variants.some((v) => v.cost.trim() && !validCost(v.cost))) {
    return "Our cost must be a dollar amount, or blank if unknown.";
  }
  if (
    draft.kind === "physical" &&
    draft.variants.some(
      (v) => v.stock.trim() && !WHOLE_NUMBER.test(v.stock.trim())
    )
  ) {
    return "Stock must be a whole number, or blank to not track it.";
  }
  return "";
}

async function uploadFile(
  getUrl: () => Promise<string>,
  file: File
): Promise<Id<"_storage">> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error(`${file.name} is larger than 25 MB`);
  }
  const response = await fetch(await getUrl(), {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  if (!response.ok) {
    throw new Error(`${file.name} could not be uploaded`);
  }
  const { storageId } = (await response.json()) as {
    storageId: Id<"_storage">;
  };
  return storageId;
}

function DescriptionEditor({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const [tab, setTab] = useState<"write" | "preview">("write");
  return (
    <div className="space-y-1.5">
      <div className="flex items-end justify-between gap-3">
        <span
          className="font-medium text-slate-700 text-sm"
          id="description-label"
        >
          Description
        </span>
        <Tabs
          className="border-b-0"
          label="Description editor"
          onChange={setTab}
          tabs={[
            { id: "write", label: "Write" },
            { id: "preview", label: "Preview" },
          ]}
          value={tab}
        />
      </div>
      <TabPanel active={tab === "write"} className="pt-0" id="write">
        <TextArea
          aria-describedby="description-hint"
          aria-labelledby="description-label"
          className="min-h-48 font-mono md:pointer-fine:text-[13px]"
          onChange={(event) => onChange(event.target.value)}
          value={value}
        />
      </TabPanel>
      <TabPanel active={tab === "preview"} className="pt-0" id="preview">
        <div className="min-h-48 rounded-md border border-slate-200 bg-slate-50/50 px-4 py-3 [&_a]:text-primary [&_a]:underline [&_ol]:list-decimal [&_ul]:list-disc">
          {value.trim() ? (
            <EmailBody body={value} />
          ) : (
            <p className="text-slate-400 text-sm">Nothing to preview yet.</p>
          )}
        </div>
      </TabPanel>
      <p className="text-slate-500 text-xs" id="description-hint">
        Markdown: **bold**, _italic_, - bulleted lists, 1. numbered lists, ##
        headings, [link text](https://…).
      </p>
    </div>
  );
}

function ImagesCard({
  draft,
  update,
  onError,
}: {
  draft: Draft;
  update: (patch: Partial<Draft>) => void;
  onError: (message: string) => void;
}) {
  const uploadUrl = useMutation(api.shopAdmin.uploadUrl);
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState("");

  async function add(files: FileList | File[]) {
    const picked = Array.from(files).filter((f) => f.type.startsWith("image/"));
    const added: ImageDraft[] = [];
    for (const [index, file] of picked.entries()) {
      setUploading(`Uploading ${index + 1} of ${picked.length}…`);
      try {
        // biome-ignore lint/performance/noAwaitInLoops: one upload at a time keeps progress readable
        const storageId = await uploadFile(() => uploadUrl(), file);
        added.push({ storageId, alt: "", url: URL.createObjectURL(file) });
      } catch (error) {
        onError(errorText(error, `${file.name} could not be uploaded.`));
        break;
      }
    }
    setUploading("");
    if (added.length) {
      update({ images: [...draft.images, ...added] });
    }
  }

  function move(from: number, to: number) {
    const images = [...draft.images];
    const [image] = images.splice(from, 1);
    if (!image) {
      return;
    }
    images.splice(to, 0, image);
    update({
      images,
      variants: remapImages(draft.variants, (i) => {
        if (i === from) {
          return to;
        }
        if (from < to && i > from && i <= to) {
          return i - 1;
        }
        if (to < from && i >= to && i < from) {
          return i + 1;
        }
        return i;
      }),
    });
  }

  function remove(at: number) {
    update({
      images: draft.images.filter((_, i) => i !== at),
      variants: remapImages(draft.variants, (i) => {
        if (i === at) {
          return;
        }
        return i > at ? i - 1 : i;
      }),
    });
  }

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Images</CardTitle>
          <CardDescription>
            The first image is the one shown in the shop grid.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <ul className="grid list-none grid-cols-2 gap-4 p-0 sm:grid-cols-3">
          {draft.images.map((image, index) => (
            <li className="space-y-2" key={image.storageId}>
              <div className="group relative aspect-square overflow-hidden rounded-lg bg-slate-100 outline outline-1 outline-black/5 -outline-offset-1">
                {image.url ? (
                  <Image
                    alt={image.alt}
                    className="h-full w-full object-cover"
                    fill
                    sizes="200px"
                    src={image.url}
                    unoptimized
                  />
                ) : null}
                {index === 0 ? (
                  <span className="absolute top-2 left-2 rounded-full bg-white/90 px-2 py-0.5 font-medium text-slate-700 text-xs shadow-xs">
                    Main
                  </span>
                ) : null}
                <div className="absolute inset-x-2 bottom-2 flex justify-between gap-1">
                  <div className="flex gap-1">
                    <IconButton
                      disabled={index === 0}
                      label={`Move image ${index + 1} earlier`}
                      onClick={() => move(index, index - 1)}
                    >
                      <IconArrowLeft
                        aria-hidden="true"
                        className="h-3.5 w-3.5"
                      />
                    </IconButton>
                    <IconButton
                      disabled={index === draft.images.length - 1}
                      label={`Move image ${index + 1} later`}
                      onClick={() => move(index, index + 1)}
                    >
                      <IconArrowRight
                        aria-hidden="true"
                        className="h-3.5 w-3.5"
                      />
                    </IconButton>
                  </div>
                  <IconButton
                    danger
                    label={`Remove image ${index + 1}`}
                    onClick={() => remove(index)}
                  >
                    <IconTrashCan aria-hidden="true" className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
              </div>
              <TextInput
                aria-label={`Alt text for image ${index + 1}`}
                onChange={(event) =>
                  update({
                    images: draft.images.map((entry, i) =>
                      i === index
                        ? { ...entry, alt: event.target.value }
                        : entry
                    ),
                  })
                }
                placeholder="Describe the image"
                value={image.alt}
              />
            </li>
          ))}
          <li>
            <button
              className="flex aspect-square w-full flex-col items-center justify-center gap-2 rounded-lg border-2 border-slate-300 border-dashed px-3 text-center text-slate-500 text-sm transition-colors hover:border-slate-400 hover:bg-slate-50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30 disabled:cursor-wait"
              disabled={uploading !== ""}
              onClick={() => input.current?.click()}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                add(event.dataTransfer.files);
              }}
              type="button"
            >
              <IconAddImage
                aria-hidden="true"
                className="h-6 w-6 text-slate-400"
              />
              <span aria-live="polite">{uploading || "Add images"}</span>
            </button>
            <input
              accept="image/*"
              aria-label="Choose images to upload"
              className="sr-only"
              multiple
              onChange={(event) => {
                if (event.target.files) {
                  add(event.target.files);
                }
                event.target.value = "";
              }}
              ref={input}
              type="file"
            />
          </li>
        </ul>
      </CardContent>
    </Card>
  );
}

function IconButton({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      aria-label={label}
      className={cn(
        "inline-flex h-8 w-8 items-center justify-center rounded-md bg-white/95 text-slate-700 shadow-xs ring-1 ring-black/5 transition-colors hover:bg-white focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-40",
        danger && "hover:text-rose-700"
      )}
      disabled={disabled}
      onClick={onClick}
      title={label}
      type="button"
    >
      {children}
    </button>
  );
}

function VariantImageSelect({
  variant,
  images,
  onChange,
  label,
}: {
  variant: VariantDraft;
  images: ImageDraft[];
  onChange: (image: number | undefined) => void;
  label: string;
}) {
  return (
    <Select
      aria-label={label}
      disabled={!images.length}
      onChange={(event) =>
        onChange(
          event.target.value === "" ? undefined : Number(event.target.value)
        )
      }
      value={variant.image ?? ""}
    >
      <option value="">Main image</option>
      {images.map((image, index) => (
        <option key={image.storageId} value={index}>
          Image {index + 1}
          {image.alt ? ` · ${image.alt.slice(0, 30)}` : ""}
        </option>
      ))}
    </Select>
  );
}

function CostInput({
  value,
  onChange,
  ...props
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-slate-500 text-sm">
        $
      </span>
      <TextInput
        {...props}
        autoComplete="off"
        className="pl-7 tabular-nums"
        inputMode="decimal"
        onChange={(e) => onChange(e.target.value)}
        placeholder="Unknown"
        value={value}
      />
    </div>
  );
}

const COST_HINT = "What we pay. Only admins see it; blank means unknown.";

function PricingCard({
  draft,
  update,
}: {
  draft: Draft;
  update: (patch: Partial<Draft>) => void;
}) {
  const physical = draft.kind === "physical";
  const setOptions = (options: OptionDraft[]) =>
    update({
      options,
      variants: syncVariants(
        options,
        renameValues(draft.options, options, draft.variants)
      ),
    });
  const setVariant = (id: string, patch: Partial<VariantDraft>) =>
    update({
      variants: draft.variants.map((v) =>
        v.id === id ? { ...v, ...patch } : v
      ),
    });
  const single = draft.options.length === 0 ? draft.variants.at(0) : undefined;

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Price and variants</CardTitle>
          <CardDescription>
            Add options like size or pack count to sell variants with their own
            price, SKU, and stock.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {single ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Price" required>
              {(p) => (
                <MoneyInput
                  {...p}
                  onChange={(cents) => setVariant(single.id, { cents })}
                  value={single.cents}
                />
              )}
            </Field>
            <Field hint={COST_HINT} label="Our cost">
              {(p) => (
                <CostInput
                  {...p}
                  onChange={(cost) => setVariant(single.id, { cost })}
                  value={single.cost}
                />
              )}
            </Field>
            <Field label="SKU">
              {(p) => (
                <TextInput
                  {...p}
                  autoComplete="off"
                  onChange={(e) =>
                    setVariant(single.id, { sku: e.target.value })
                  }
                  spellCheck={false}
                  value={single.sku}
                />
              )}
            </Field>
            {physical ? (
              <Field hint="Blank means not tracked." label="Stock">
                {(p) => (
                  <TextInput
                    {...p}
                    className="tabular-nums"
                    inputMode="numeric"
                    onChange={(e) =>
                      setVariant(single.id, { stock: e.target.value })
                    }
                    value={single.stock}
                  />
                )}
              </Field>
            ) : null}
          </div>
        ) : null}

        {draft.options.length ? (
          <fieldset className="space-y-3">
            <legend className="mb-2 font-medium text-slate-700 text-sm">
              Options
            </legend>
            {draft.options.map((option, index) => (
              <div
                className="grid gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-end"
                key={option.key}
              >
                <Field label={`Option ${index + 1} name`}>
                  {(p) => (
                    <TextInput
                      {...p}
                      autoComplete="off"
                      onChange={(e) =>
                        setOptions(
                          draft.options.map((o) =>
                            o.key === option.key
                              ? { ...o, name: e.target.value }
                              : o
                          )
                        )
                      }
                      placeholder="Size"
                      value={option.name}
                    />
                  )}
                </Field>
                <Field label="Values, separated by commas">
                  {(p) => (
                    <TextInput
                      {...p}
                      autoComplete="off"
                      onChange={(e) =>
                        setOptions(
                          draft.options.map((o) =>
                            o.key === option.key
                              ? { ...o, values: e.target.value }
                              : o
                          )
                        )
                      }
                      placeholder="Small, Medium, Large"
                      value={option.values}
                    />
                  )}
                </Field>
                <Button
                  aria-label={`Remove option ${option.name || index + 1}`}
                  className="h-10 sm:w-10 sm:px-0"
                  onClick={() =>
                    setOptions(
                      draft.options.filter((o) => o.key !== option.key)
                    )
                  }
                  size="sm"
                  variant="ghost"
                >
                  <IconCrossMedium aria-hidden="true" className="h-4 w-4" />
                  <span className="sm:sr-only">Remove option</span>
                </Button>
              </div>
            ))}
          </fieldset>
        ) : null}

        {draft.options.length < MAX_OPTIONS ? (
          <Button
            onClick={() =>
              setOptions([
                ...draft.options,
                { key: newKey(), name: "", values: "" },
              ])
            }
            size="sm"
            variant="secondary"
          >
            <IconPlusLarge aria-hidden="true" className="h-4 w-4" />
            {draft.options.length ? "Add another option" : "Add options"}
          </Button>
        ) : null}

        {draft.options.length ? (
          <Table className="min-w-[820px]">
            <THead>
              <tr>
                <TH>Variant</TH>
                <TH className="w-36">Price</TH>
                <TH className="w-36">Our cost</TH>
                <TH className="w-36">SKU</TH>
                {physical ? <TH className="w-32">Stock</TH> : null}
                <TH className="w-44">Image</TH>
              </tr>
            </THead>
            <TBody>
              {draft.variants.map((variant) => {
                const name = variantTitle(variant.options) || "Untitled";
                return (
                  <TR key={variant.id}>
                    <TD className="whitespace-nowrap font-medium text-slate-900">
                      {name}
                    </TD>
                    <TD>
                      <MoneyInput
                        aria-label={`Price for ${name}`}
                        onChange={(cents) => setVariant(variant.id, { cents })}
                        value={variant.cents}
                      />
                    </TD>
                    <TD>
                      <CostInput
                        aria-label={`Our cost for ${name}`}
                        onChange={(cost) => setVariant(variant.id, { cost })}
                        value={variant.cost}
                      />
                    </TD>
                    <TD>
                      <TextInput
                        aria-label={`SKU for ${name}`}
                        autoComplete="off"
                        onChange={(e) =>
                          setVariant(variant.id, { sku: e.target.value })
                        }
                        spellCheck={false}
                        value={variant.sku}
                      />
                    </TD>
                    {physical ? (
                      <TD>
                        <TextInput
                          aria-label={`Stock for ${name}`}
                          className="tabular-nums"
                          inputMode="numeric"
                          onChange={(e) =>
                            setVariant(variant.id, { stock: e.target.value })
                          }
                          placeholder="Not tracked"
                          value={variant.stock}
                        />
                      </TD>
                    ) : null}
                    <TD>
                      <VariantImageSelect
                        images={draft.images}
                        label={`Image for ${name}`}
                        onChange={(image) => setVariant(variant.id, { image })}
                        variant={variant}
                      />
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        ) : null}
      </CardContent>
    </Card>
  );
}

function FileDelivery({
  draft,
  update,
  onError,
}: {
  draft: Draft;
  update: (patch: Partial<Draft>) => void;
  onError: (message: string) => void;
}) {
  const uploadUrl = useMutation(api.shopAdmin.uploadUrl);
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  let uploadLabel = draft.file.storageId ? "Replace file" : "Choose file";
  if (uploading) {
    uploadLabel = "Uploading…";
  }
  const setFile = (patch: Partial<Draft["file"]>) =>
    update({ file: { ...draft.file, ...patch } });
  return (
    <div className="space-y-4">
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">How buyers get the file</legend>
        {(
          [
            { id: "upload", label: "Upload a file", icon: IconArrowOutOfBox },
            { id: "link", label: "Link to a file", icon: IconChainLink2 },
          ] as const
        ).map(({ id, label, icon: Icon }) => (
          <label
            className={cn(
              "flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/30",
              draft.fileMode === id
                ? "border-primary bg-primary/5 text-primary"
                : "border-slate-300 text-slate-700 hover:bg-slate-50"
            )}
            key={id}
          >
            <input
              checked={draft.fileMode === id}
              className="sr-only"
              name="file-mode"
              onChange={() => update({ fileMode: id })}
              type="radio"
            />
            <Icon aria-hidden={true} className="h-4 w-4" />
            {label}
          </label>
        ))}
      </fieldset>
      {draft.fileMode === "upload" ? (
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-slate-200 bg-slate-50/60 px-3 py-2 text-sm">
            <IconFileText
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-slate-400"
            />
            <span className="truncate text-slate-700">
              {draft.file.storageId
                ? draft.file.name || "Uploaded file"
                : "No file uploaded yet"}
            </span>
          </div>
          <Button
            disabled={uploading}
            onClick={() => input.current?.click()}
            size="sm"
            variant="secondary"
          >
            <IconArrowOutOfBox aria-hidden="true" className="h-4 w-4" />
            {uploadLabel}
          </Button>
          <input
            aria-label="Choose the file buyers download"
            className="sr-only"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) {
                return;
              }
              setUploading(true);
              try {
                const storageId = await uploadFile(() => uploadUrl(), file);
                setFile({ storageId, name: file.name });
              } catch (error) {
                onError(
                  errorText(error, `${file.name} could not be uploaded.`)
                );
              } finally {
                setUploading(false);
              }
            }}
            ref={input}
            type="file"
          />
        </div>
      ) : (
        <Field hint="Must start with https://." label="Link" required>
          {(p) => (
            <TextInput
              {...p}
              autoComplete="off"
              inputMode="url"
              onChange={(e) => setFile({ url: e.target.value })}
              placeholder="https://"
              spellCheck={false}
              type="url"
              value={draft.file.url}
            />
          )}
        </Field>
      )}
      <Field hint="What buyers see on the download button." label="File name">
        {(p) => (
          <TextInput
            {...p}
            autoComplete="off"
            onChange={(e) => setFile({ name: e.target.value })}
            value={draft.file.name}
          />
        )}
      </Field>
    </div>
  );
}

type ShopMaterial = FunctionReturnType<
  typeof api.shopAdmin.shopMaterials
>[number];

function MaterialLevels({ pool }: { pool: ShopMaterial }) {
  if (pool.kind !== "keycode") {
    return (
      <>
        Buyers get this {pool.kind === "pdf" ? "PDF" : "link"} in their receipt
        and account.
        {pool.defaultPrice
          ? ` Default price ${formatMoney(pool.defaultPrice)}.`
          : ""}
      </>
    );
  }
  const waiting = (pool.studentsWaiting ?? 0) + (pool.shopWaiting ?? 0);
  return (
    <>
      <span className="tabular-nums">{pool.available}</span> codes left
      {waiting ? (
        <>
          , <span className="tabular-nums">{pool.studentsWaiting}</span>{" "}
          students and <span className="tabular-nums">{pool.shopWaiting}</span>{" "}
          shop orders waiting
        </>
      ) : null}
      . Students and shop buyers share this pool; add codes in{" "}
      <Link className="underline" href="/admin/materials">
        Materials &amp; keycodes
      </Link>
      .
    </>
  );
}

function DeliveryCard({
  draft,
  update,
  onError,
}: {
  draft: Draft;
  update: (patch: Partial<Draft>) => void;
  onError: (message: string) => void;
}) {
  const pools = useQuery(api.shopAdmin.shopMaterials);
  const pool = pools?.find((p) => p.id === draft.materialId);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Delivery</CardTitle>
          <CardDescription>{KIND_HINTS[draft.kind]}</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <fieldset className="grid gap-2 sm:grid-cols-2">
          <legend className="sr-only">Product type</legend>
          {(Object.keys(KIND_LABELS) as ProductKind[]).map((kind) => (
            <label
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 font-medium text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/30",
                draft.kind === kind
                  ? "border-primary bg-primary/5 text-slate-900"
                  : "border-slate-300 text-slate-700 hover:bg-slate-50"
              )}
              key={kind}
            >
              <input
                checked={draft.kind === kind}
                className="h-4 w-4 accent-primary"
                name="kind"
                onChange={() => update({ kind })}
                type="radio"
              />
              {KIND_LABELS[kind]}
            </label>
          ))}
        </fieldset>
        {draft.kind === "keycode" ? (
          <Field
            hint={
              pool ? (
                <MaterialLevels pool={pool} />
              ) : (
                <>
                  Choose a keycode pool, PDF, or link from{" "}
                  <Link className="underline" href="/admin/materials">
                    Materials &amp; keycodes
                  </Link>
                  . Classes and the shop draw from the same codes.
                </>
              )
            }
            label="Material"
            required
          >
            {(p) => (
              <Select
                {...p}
                disabled={pools === undefined}
                onChange={(e) => {
                  const picked = pools?.find((m) => m.id === e.target.value);
                  const price = picked?.defaultPrice;
                  update({
                    materialId: picked?.id,
                    variants:
                      price && draft.variants.every((v) => v.cents === 0)
                        ? draft.variants.map((v) => ({ ...v, cents: price }))
                        : draft.variants,
                  });
                }}
                value={draft.materialId ?? ""}
              >
                <option value="">
                  {pools === undefined
                    ? "Loading materials…"
                    : "Choose a material"}
                </option>
                {pools?.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.kind === "keycode"
                      ? `${option.title} (${option.available} codes left)`
                      : `${option.title} (${option.kind === "pdf" ? "PDF" : "link"})`}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        {draft.kind === "file" ? (
          <FileDelivery draft={draft} onError={onError} update={update} />
        ) : null}
      </CardContent>
    </Card>
  );
}

function SettingsCard({
  draft,
  update,
}: {
  draft: Draft;
  update: (patch: Partial<Draft>) => void;
}) {
  const categories = useQuery(api.shopAdmin.categories);
  return (
    <Card>
      <CardContent className="space-y-5">
        <div className="space-y-3">
          <Toggle
            checked={draft.active}
            description="Hidden products stay out of the shop but keep their link for admins."
            label="Visible in the shop"
            onChange={(active) => update({ active })}
          />
          <Toggle
            checked={draft.instructorsOnly}
            description="Only signed-in instructors and aligned instructors can buy it."
            label="Instructors only"
            onChange={(instructorsOnly) => update({ instructorsOnly })}
          />
        </div>
        <fieldset className="space-y-2">
          <legend className="mb-2 w-full border-slate-100 border-t pt-4 font-medium text-slate-700 text-sm">
            Categories
          </legend>
          {categories === undefined ? <Skeleton className="h-16" /> : null}
          {categories?.length === 0 ? (
            <p className="text-slate-500 text-sm">
              No categories yet. Create them on the{" "}
              <Link className="underline" href="/admin/shop">
                products page
              </Link>
              .
            </p>
          ) : null}
          {categories?.map((category) => (
            <Toggle
              checked={draft.categoryIds.includes(category._id)}
              key={category._id}
              label={category.title}
              onChange={(checked) =>
                update({
                  categoryIds: checked
                    ? [...draft.categoryIds, category._id]
                    : draft.categoryIds.filter((id) => id !== category._id),
                })
              }
            />
          ))}
        </fieldset>
        <div className="border-slate-100 border-t pt-4">
          <TaxCodeSelect
            onChange={(taxCode) => update({ taxCode })}
            value={draft.taxCode}
          />
        </div>
      </CardContent>
    </Card>
  );
}

function ProductForm({
  id,
  initial,
}: {
  id?: Id<"shopProducts">;
  initial: Draft;
}) {
  const router = useRouter();
  const created = useSearchParams()?.get("created") === "1";
  const save = useMutation(api.shopAdmin.saveProduct);
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(created ? "Product created." : "");
  const [tone, setTone] = useState<"success" | "danger">("success");
  const update = (patch: Partial<Draft>) =>
    setDraft((d) => ({ ...d, ...patch }));
  const fail = (text: string) => {
    setTone("danger");
    setMessage(text);
  };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setMessage("");
    const invalid = problem(draft);
    if (invalid) {
      fail(invalid);
      return;
    }
    setSaving(true);
    try {
      const input = toInput(draft);
      const saved = await save({ id, ...input });
      if (id) {
        setDraft((d) => ({
          ...d,
          variants: d.variants.map((variant) => ({
            ...variant,
            stockSeen: input.variants.find((sent) => sent.id === variant.id)
              ?.stock,
          })),
        }));
        setTone("success");
        setMessage("Saved.");
      } else {
        router.replace(`/admin/shop/${saved}?created=1`);
      }
    } catch (error) {
      fail(errorText(error, "The product could not be saved."));
    } finally {
      setSaving(false);
    }
  }

  const saveButton = (
    <Button disabled={saving} form={FORM_ID} size="sm" type="submit">
      {saving ? "Saving…" : "Save product"}
    </Button>
  );

  return (
    <form className="space-y-6" id={FORM_ID} noValidate onSubmit={submit}>
      <PageHeader
        actions={
          <>
            <Button href="/admin/shop" size="sm" variant="ghost">
              Cancel
            </Button>
            {saveButton}
          </>
        }
        eyebrow={
          <Link className="hover:underline" href="/admin/shop">
            Shop · Products
          </Link>
        }
        title={id ? initial.title || "Untitled product" : "New product"}
      />
      <ResultNotice message={message} tone={tone} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardContent className="space-y-5">
              <Field label="Title" required>
                {(p) => (
                  <TextInput
                    {...p}
                    autoComplete="off"
                    onChange={(e) =>
                      update({
                        title: e.target.value,
                        slug: draft.slugEdited
                          ? draft.slug
                          : slugify(e.target.value),
                      })
                    }
                    value={draft.title}
                  />
                )}
              </Field>
              <Field
                hint="Lowercase letters, numbers, and dashes. Changing it breaks old links."
                label="URL"
                required
              >
                {(p) => (
                  <div className="flex items-stretch">
                    <span className="inline-flex items-center rounded-l-md border border-slate-300 border-r-0 bg-slate-50 px-3 text-slate-500 text-sm">
                      {draft.instructorsOnly ? "/instructor/shop/" : "/shop/"}
                    </span>
                    <TextInput
                      {...p}
                      autoComplete="off"
                      className="rounded-l-none"
                      onChange={(e) =>
                        update({ slug: e.target.value, slugEdited: true })
                      }
                      spellCheck={false}
                      value={draft.slug}
                    />
                  </div>
                )}
              </Field>
              <DescriptionEditor
                onChange={(description) => update({ description })}
                value={draft.description}
              />
            </CardContent>
          </Card>
          <ImagesCard draft={draft} onError={fail} update={update} />
          <DeliveryCard draft={draft} onError={fail} update={update} />
          <PricingCard draft={draft} update={update} />
        </div>
        <div className="space-y-6 lg:sticky lg:top-8">
          <SettingsCard draft={draft} update={update} />
          <div className="flex justify-end">{saveButton}</div>
        </div>
      </div>
    </form>
  );
}

export function NewShopProduct() {
  const [initial] = useState(emptyDraft);
  return <ProductForm initial={initial} />;
}

export function EditShopProduct({ id }: { id: Id<"shopProducts"> }) {
  const product = useQuery(api.shopAdmin.productDetail, { id });
  if (product === undefined) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-72" />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <Skeleton className="h-[32rem]" />
          <Skeleton className="h-80" />
        </div>
      </div>
    );
  }
  if (product === null) {
    return (
      <EmptyState
        action={
          <Button href="/admin/shop" size="sm">
            Back to products
          </Button>
        }
        title="Product not found"
      />
    );
  }
  return <ProductForm id={id} initial={draftFrom(product)} key={id} />;
}
