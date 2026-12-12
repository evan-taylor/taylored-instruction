"use client";
import {
  IconArchive,
  IconArrowDown,
  IconArrowRotateCounterClockwise,
  IconArrowUp,
  IconCloudDownload,
  IconDotGrid2x3,
  IconImages1,
  IconPackage,
  IconPencil,
  IconPlusLarge,
  IconTag,
  IconTrashCan,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { KIND_LABELS, priceLabel } from "@/components/admin/shop-format";
import { errorText } from "@/components/registration/errors";
import { pluralize } from "@/components/registration/format";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog, Modal } from "@/components/ui/dialog";
import { Field, TextArea, TextInput } from "@/components/ui/field";
import { MenuItem, RowMenu } from "@/components/ui/menu";
import {
  EmptyState,
  ListState,
  PageHeader,
  ResultNotice,
} from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { slugify } from "@/shared/shop/domain";

type Product = FunctionReturnType<typeof api.shopAdmin.products>[number];
type Category = FunctionReturnType<typeof api.shopAdmin.categories>[number];
type View = "active" | "archived" | "categories";
type Report = (message: string, tone: "success" | "danger") => void;

function moved<T>(list: T[], from: number, to: number) {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item !== undefined) {
    next.splice(to, 0, item);
  }
  return next;
}

function Thumbnail({ product }: { product: Product }) {
  const url = product.imageUrls.at(0);
  return (
    <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100 outline outline-1 outline-black/5 -outline-offset-1">
      {url ? (
        <Image
          alt={product.images.at(0)?.alt ?? ""}
          className="h-full w-full object-cover"
          height={44}
          src={url}
          unoptimized
          width={44}
        />
      ) : (
        <IconImages1 aria-hidden="true" className="h-4 w-4 text-slate-400" />
      )}
    </div>
  );
}

function StockCell({ product }: { product: Product }) {
  if (product.kind === "keycode") {
    if (product.poolTitle === undefined) {
      return <Badge tone="danger">No keycode pool</Badge>;
    }
    const available = product.poolAvailable ?? 0;
    return (
      <div>
        <span
          className={cn(
            "tabular-nums",
            available === 0 && "font-medium text-rose-700"
          )}
        >
          {pluralize(available, "code")} left
        </span>
        <span className="block text-slate-500 text-xs">
          {product.poolTitle}
        </span>
      </div>
    );
  }
  if (product.kind === "file") {
    return (
      <span className="text-slate-500">
        {product.file?.url ? "Link" : "Uploaded file"}
      </span>
    );
  }
  const tracked = product.variants.filter((v) => v.stock !== undefined);
  if (!tracked.length) {
    return <span className="text-slate-500">Not tracked</span>;
  }
  const total = tracked.reduce((sum, v) => sum + (v.stock ?? 0), 0);
  const soldOut = tracked.filter((v) => (v.stock ?? 0) <= 0).length;
  return (
    <div>
      <span className={cn("tabular-nums", total <= 0 && "text-rose-700")}>
        {total} in stock
      </span>
      {soldOut && product.variants.length > 1 ? (
        <span className="block text-rose-700 text-xs">
          {soldOut} of {product.variants.length} variants sold out
        </span>
      ) : null}
    </div>
  );
}

function ProductTitle({ product }: { product: Product }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Thumbnail product={product} />
      <div className="min-w-0">
        <Link
          className="block truncate font-medium text-slate-900 hover:underline"
          href={`/admin/shop/${product._id}`}
        >
          {product.title}
        </Link>
        <span className="block truncate text-slate-500 text-xs">
          {product.variants.length > 1
            ? `${product.variants.length} variants · `
            : ""}
          /{product.slug}
        </span>
      </div>
    </div>
  );
}

function StatusCell({ product }: { product: Product }) {
  return (
    <div className="flex flex-wrap gap-1">
      {product.active ? (
        <Badge tone="success">Active</Badge>
      ) : (
        <Badge tone="neutral">Hidden</Badge>
      )}
      {product.instructorsOnly ? (
        <Badge tone="info">Instructors only</Badge>
      ) : null}
    </div>
  );
}

function ActiveProducts({
  products,
  report,
}: {
  products: Product[];
  report: Report;
}) {
  const reorder = useMutation(api.shopAdmin.reorderProducts);
  const archive = useMutation(api.shopAdmin.archiveProduct);
  const [draft, setDraft] = useState<Id<"shopProducts">[] | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [archiving, setArchiving] = useState<Product | null>(null);
  const rows = draft
    ? draft.flatMap((id) => products.filter((p) => p._id === id))
    : products;

  async function move(from: number, to: number) {
    if (from === to || to < 0 || to >= rows.length) {
      return;
    }
    const ids = moved(
      rows.map((p) => p._id),
      from,
      to
    );
    setDraft(ids);
    try {
      await reorder({ ids });
    } catch (error) {
      report(errorText(error, "The new order could not be saved."), "danger");
    } finally {
      setDraft(null);
    }
  }

  return (
    <>
      <Table wrapperClassName="relative">
        <THead>
          <tr>
            <TH className="w-20">
              <span className="sr-only">Order</span>
            </TH>
            <TH>Product</TH>
            <TH>Status</TH>
            <TH>Kind</TH>
            <TH className="text-right">Price</TH>
            <TH>Stock</TH>
            <TH className="text-right">
              <span className="sr-only">Actions</span>
            </TH>
          </tr>
        </THead>
        <TBody>
          {rows.map((product, index) => (
            <TR
              className={cn(
                dragging === index && "opacity-50",
                over === index &&
                  dragging !== null &&
                  dragging !== index &&
                  "bg-primary/5 shadow-[inset_0_2px_0_0_var(--color-primary)]"
              )}
              draggable
              key={product._id}
              onDragEnd={() => {
                setDragging(null);
                setOver(null);
              }}
              onDragOver={(event) => {
                event.preventDefault();
                setOver(index);
              }}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                setDragging(index);
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (dragging !== null) {
                  move(dragging, index);
                }
                setDragging(null);
                setOver(null);
              }}
            >
              <TD className="pr-0">
                <div className="flex items-center gap-0.5 text-slate-400">
                  <IconDotGrid2x3
                    aria-hidden="true"
                    className="h-4 w-4 cursor-grab"
                  />
                  <button
                    aria-label={`Move ${product.title} up`}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-30"
                    disabled={index === 0 || draft !== null}
                    onClick={() => move(index, index - 1)}
                    type="button"
                  >
                    <IconArrowUp aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                  <button
                    aria-label={`Move ${product.title} down`}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-30"
                    disabled={index === rows.length - 1 || draft !== null}
                    onClick={() => move(index, index + 1)}
                    type="button"
                  >
                    <IconArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              </TD>
              <TD className="max-w-80">
                <ProductTitle product={product} />
              </TD>
              <TD>
                <StatusCell product={product} />
              </TD>
              <TD className="whitespace-nowrap">{KIND_LABELS[product.kind]}</TD>
              <TD className="whitespace-nowrap text-right tabular-nums">
                {priceLabel(product.variants)}
              </TD>
              <TD className="whitespace-nowrap">
                <StockCell product={product} />
              </TD>
              <TD className="text-right">
                <RowMenu label={`More actions for ${product.title}`}>
                  <MenuItem
                    href={`/admin/shop/${product._id}`}
                    icon={IconPencil}
                  >
                    Edit product
                  </MenuItem>
                  <MenuItem
                    danger
                    icon={IconArchive}
                    onSelect={() => setArchiving(product)}
                  >
                    Archive
                  </MenuItem>
                </RowMenu>
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      <p className="mt-2 text-slate-500 text-xs">
        Drag rows or use the arrows to set the order products appear in the
        shop.
      </p>
      <ConfirmDialog
        confirmLabel="Archive product"
        danger
        description="It leaves the shop and this list. Past orders keep their details, and you can restore it from Archived."
        onClose={() => setArchiving(null)}
        onConfirm={async () => {
          if (!archiving) {
            return;
          }
          await archive({ id: archiving._id, archived: true });
          report(`Archived ${archiving.title}.`, "success");
          setArchiving(null);
        }}
        open={archiving !== null}
        title={`Archive ${archiving?.title ?? "this product"}?`}
      />
    </>
  );
}

function ArchivedProducts({
  products,
  report,
}: {
  products: Product[];
  report: Report;
}) {
  const archive = useMutation(api.shopAdmin.archiveProduct);
  const [restoring, setRestoring] = useState<Id<"shopProducts"> | null>(null);
  return (
    <Table wrapperClassName="relative">
      <THead>
        <tr>
          <TH>Product</TH>
          <TH>Kind</TH>
          <TH className="text-right">Price</TH>
          <TH className="text-right">
            <span className="sr-only">Actions</span>
          </TH>
        </tr>
      </THead>
      <TBody>
        {products.map((product) => (
          <TR key={product._id}>
            <TD className="max-w-96">
              <ProductTitle product={product} />
            </TD>
            <TD className="whitespace-nowrap">{KIND_LABELS[product.kind]}</TD>
            <TD className="whitespace-nowrap text-right tabular-nums">
              {priceLabel(product.variants)}
            </TD>
            <TD className="text-right">
              <Button
                disabled={restoring === product._id}
                onClick={async () => {
                  setRestoring(product._id);
                  try {
                    await archive({ id: product._id, archived: false });
                    report(
                      `Restored ${product.title}. It's at the end of the product list.`,
                      "success"
                    );
                  } catch (error) {
                    report(errorText(error), "danger");
                  } finally {
                    setRestoring(null);
                  }
                }}
                size="xs"
                variant="secondary"
              >
                <IconArrowRotateCounterClockwise
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                />
                {restoring === product._id ? "Restoring…" : "Restore"}
              </Button>
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

type CategoryDraft = {
  id?: Id<"shopCategories">;
  title: string;
  slug: string;
  description: string;
  slugEdited: boolean;
};

function CategoryEditor({
  draft,
  open,
  onClose,
  report,
}: {
  draft: CategoryDraft;
  open: boolean;
  onClose: () => void;
  report: Report;
}) {
  const save = useMutation(api.shopAdmin.saveCategory);
  const [form, setForm] = useState(draft);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const formId = "shop-category-form";
  return (
    <Modal
      footer={
        <>
          <Button onClick={onClose} size="sm" variant="secondary">
            Cancel
          </Button>
          <Button disabled={saving} form={formId} size="sm" type="submit">
            {saving ? "Saving…" : "Save category"}
          </Button>
        </>
      }
      onClose={onClose}
      open={open}
      title={draft.id ? "Edit category" : "New category"}
    >
      <form
        className="space-y-4"
        id={formId}
        onSubmit={async (event) => {
          event.preventDefault();
          setError("");
          setSaving(true);
          try {
            await save({
              id: form.id,
              title: form.title,
              slug: form.slug,
              description: form.description,
            });
            report(`Saved ${form.title.trim()}.`, "success");
            onClose();
          } catch (failure) {
            setError(errorText(failure));
          } finally {
            setSaving(false);
          }
        }}
      >
        <Field label="Name" required>
          {(p) => (
            <TextInput
              {...p}
              autoComplete="off"
              autoFocus
              onChange={(e) =>
                setForm({
                  ...form,
                  title: e.target.value,
                  slug: form.slugEdited ? form.slug : slugify(e.target.value),
                })
              }
              value={form.title}
            />
          )}
        </Field>
        <Field
          hint="Lowercase letters, numbers, and dashes. Changing it breaks old links."
          label="URL"
          required
        >
          {(p) => (
            <TextInput
              {...p}
              autoComplete="off"
              onChange={(e) =>
                setForm({ ...form, slug: e.target.value, slugEdited: true })
              }
              spellCheck={false}
              value={form.slug}
            />
          )}
        </Field>
        <Field hint="Optional. Shown on the category page." label="Description">
          {(p) => (
            <TextArea
              {...p}
              onChange={(e) =>
                setForm({ ...form, description: e.target.value })
              }
              value={form.description}
            />
          )}
        </Field>
        <ResultNotice message={error} tone="danger" />
      </form>
    </Modal>
  );
}

function Categories({
  categories,
  report,
}: {
  categories: Category[];
  report: Report;
}) {
  const reorder = useMutation(api.shopAdmin.reorderCategories);
  const remove = useMutation(api.shopAdmin.deleteCategory);
  const [editing, setEditing] = useState<{
    draft: CategoryDraft;
    open: boolean;
    version: number;
  }>({
    draft: { title: "", slug: "", description: "", slugEdited: false },
    open: false,
    version: 0,
  });
  const edit = (draft: CategoryDraft) =>
    setEditing({ draft, open: true, version: editing.version + 1 });
  const [deleting, setDeleting] = useState<Category | null>(null);
  const [pending, setPending] = useState<Id<"shopCategories">[] | null>(null);
  const rows = pending
    ? pending.flatMap((id) => categories.filter((c) => c._id === id))
    : categories;

  async function move(from: number, to: number) {
    const ids = moved(
      rows.map((c) => c._id),
      from,
      to
    );
    setPending(ids);
    try {
      await reorder({ ids });
    } catch (error) {
      report(errorText(error), "danger");
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-slate-500 text-sm">
          Categories group products on the shop page, in this order. A product
          can be in several.
        </p>
        <Button
          onClick={() =>
            edit({ title: "", slug: "", description: "", slugEdited: false })
          }
          size="sm"
          variant="secondary"
        >
          <IconPlusLarge aria-hidden="true" className="h-4 w-4" />
          New category
        </Button>
      </div>
      {rows.length ? (
        <Table className="min-w-[520px]" wrapperClassName="relative">
          <THead>
            <tr>
              <TH className="w-20">
                <span className="sr-only">Order</span>
              </TH>
              <TH>Category</TH>
              <TH className="text-right">Products</TH>
              <TH className="text-right">
                <span className="sr-only">Actions</span>
              </TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((category, index) => (
              <TR key={category._id}>
                <TD className="pr-0">
                  <div className="flex items-center gap-0.5 text-slate-400">
                    <button
                      aria-label={`Move ${category.title} up`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-30"
                      disabled={index === 0 || pending !== null}
                      onClick={() => move(index, index - 1)}
                      type="button"
                    >
                      <IconArrowUp aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button
                      aria-label={`Move ${category.title} down`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-30"
                      disabled={index === rows.length - 1 || pending !== null}
                      onClick={() => move(index, index + 1)}
                      type="button"
                    >
                      <IconArrowDown
                        aria-hidden="true"
                        className="h-3.5 w-3.5"
                      />
                    </button>
                  </div>
                </TD>
                <TD>
                  <span className="block font-medium text-slate-900">
                    {category.title}
                  </span>
                  <span className="block text-slate-500 text-xs">
                    /{category.slug}
                  </span>
                </TD>
                <TD className="text-right tabular-nums">
                  {category.productCount}
                </TD>
                <TD className="text-right">
                  <RowMenu label={`More actions for ${category.title}`}>
                    <MenuItem
                      icon={IconPencil}
                      onSelect={() =>
                        edit({
                          id: category._id,
                          title: category.title,
                          slug: category.slug,
                          description: category.description ?? "",
                          slugEdited: true,
                        })
                      }
                    >
                      Edit
                    </MenuItem>
                    <MenuItem
                      danger
                      icon={IconTrashCan}
                      onSelect={() => setDeleting(category)}
                    >
                      Delete
                    </MenuItem>
                  </RowMenu>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      ) : (
        <EmptyState
          description="Create one, or import Shopify's collections with Import from Shopify."
          icon={<IconTag aria-hidden="true" className="h-6 w-6" />}
          title="No categories yet"
        />
      )}
      <CategoryEditor
        draft={editing.draft}
        key={editing.version}
        onClose={() => setEditing({ ...editing, open: false })}
        open={editing.open}
        report={report}
      />
      <ConfirmDialog
        confirmLabel="Delete category"
        danger
        description={
          deleting?.productCount
            ? `${pluralize(deleting.productCount, "product")} will no longer be listed under it. The products themselves stay.`
            : "No products use it."
        }
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) {
            return;
          }
          await remove({ id: deleting._id });
          report(`Deleted ${deleting.title}.`, "success");
          setDeleting(null);
        }}
        open={deleting !== null}
        title={`Delete ${deleting?.title ?? "this category"}?`}
      />
    </div>
  );
}

function ImportButton({ report }: { report: Report }) {
  const run = useAction(api.shopImport.importShopify);
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [catalog, setCatalog] = useState<File | null>(null);
  return (
    <>
      <Button onClick={() => setOpen(true)} size="sm" variant="secondary">
        <IconCloudDownload aria-hidden="true" className="h-4 w-4" />
        Import from Shopify
      </Button>
      <ConfirmDialog
        busy={running}
        confirmLabel={running ? "Importing…" : "Import"}
        description="Copies every product, image, and collection from the Shopify store. Products imported before are updated in place, so running it again is safe."
        onClose={() => {
          if (!running) {
            setOpen(false);
          }
        }}
        onConfirm={async () => {
          setRunning(true);
          try {
            const result = await run(
              catalog ? { catalog: await catalog.text() } : {}
            );
            report(
              `Importing ${pluralize(result.products, "product")} and ${pluralize(result.categories, "category", "categories")} from Shopify. Products and images appear here over the next minute.`,
              "success"
            );
            setOpen(false);
          } catch (error) {
            report(errorText(error), "danger");
          } finally {
            setRunning(false);
          }
        }}
        open={open}
        title="Import from Shopify?"
      >
        <label className="block text-slate-700 text-sm">
          <span className="font-medium">products.json (optional)</span>
          <span className="mt-1 block text-slate-500">
            If Shopify refuses our servers, open
            taylored-instruction.myshopify.com/products.json in your browser,
            save the page, and choose the file here.
          </span>
          <input
            accept="application/json,.json"
            className="mt-2 block w-full text-sm"
            onChange={(event) => setCatalog(event.target.files?.[0] ?? null)}
            type="file"
          />
        </label>
      </ConfirmDialog>
    </>
  );
}

export function ShopProducts() {
  const [view, setView] = useState<View>("active");
  const active = useQuery(api.shopAdmin.products, { archived: false });
  const archived = useQuery(api.shopAdmin.products, { archived: true });
  const categories = useQuery(api.shopAdmin.categories);
  const [message, setMessage] = useState("");
  const [tone, setTone] = useState<"success" | "danger">("success");
  const report: Report = (text, nextTone) => {
    setMessage(text);
    setTone(nextTone);
  };
  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          <>
            <ImportButton report={report} />
            <Button href="/admin/shop/new" size="sm">
              <IconPlusLarge aria-hidden="true" className="h-4 w-4" />
              New product
            </Button>
          </>
        }
        description="What the shop sells, in the order customers see it."
        eyebrow="Shop"
        title="Products"
      />
      <ResultNotice message={message} tone={tone} />
      <div>
        <Tabs
          label="Product lists"
          onChange={setView}
          tabs={[
            { id: "active", label: "Products", count: active?.length },
            { id: "archived", label: "Archived", count: archived?.length },
            {
              id: "categories",
              label: "Categories",
              count: categories?.length,
            },
          ]}
          value={view}
        />
        <TabPanel active={view === "active"} id="active">
          <ListState
            empty={active?.length === 0}
            emptyState={
              <EmptyState
                action={
                  <Button href="/admin/shop/new" size="sm">
                    New product
                  </Button>
                }
                description="Add a product, or bring the current catalog over with Import from Shopify."
                icon={<IconPackage aria-hidden="true" className="h-6 w-6" />}
                title="No products yet"
              />
            }
            loading={active === undefined}
          >
            <ActiveProducts products={active ?? []} report={report} />
          </ListState>
        </TabPanel>
        <TabPanel active={view === "archived"} id="archived">
          <ListState
            empty={archived?.length === 0}
            emptyState={
              <EmptyState
                description="Archived products leave the shop but keep their order history."
                icon={<IconArchive aria-hidden="true" className="h-6 w-6" />}
                title="Nothing archived"
              />
            }
            loading={archived === undefined}
          >
            <ArchivedProducts products={archived ?? []} report={report} />
          </ListState>
        </TabPanel>
        <TabPanel active={view === "categories"} id="categories">
          <ListState
            empty={false}
            emptyState={null}
            loading={categories === undefined}
          >
            <Categories categories={categories ?? []} report={report} />
          </ListState>
        </TabPanel>
      </div>
    </div>
  );
}
