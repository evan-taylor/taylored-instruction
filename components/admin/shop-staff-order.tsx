"use client";
import {
  IconPlusLarge,
  IconTrashCan,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type * as React from "react";
import { useState } from "react";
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
  Money,
  MoneyInput,
  Select,
  TextArea,
  TextInput,
  Toggle,
} from "@/components/ui/field";
import {
  PageHeader,
  ResultNotice,
  Skeleton,
} from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { formatMoney } from "@/shared/registration/domain";
import { MAX_LINE_QUANTITY } from "@/shared/shop/domain";

type Products = FunctionReturnType<typeof api.shopStaffOrders.billableProducts>;
type Product = Products[number];
type LineDraft = {
  key: string;
  productId: Id<"shopProducts">;
  variantId: string;
  quantity: number;
  /** A price for this order only; absent uses the product's price. */
  cents?: number;
};
type Address = {
  name: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
  phone: string;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const EMPTY_ADDRESS: Address = {
  name: "",
  line1: "",
  line2: "",
  city: "",
  state: "",
  postalCode: "",
  phone: "",
};

function CustomerCard({
  email,
  name,
  setEmail,
  setName,
}: {
  email: string;
  name: string;
  setEmail: (email: string) => void;
  setName: (name: string) => void;
}) {
  const valid = EMAIL.test(email.trim());
  const existing = useQuery(
    api.shopStaffOrders.customerLookup,
    valid ? { email } : "skip"
  );
  let hint: string | undefined;
  if (existing) {
    hint = `Existing account${existing.name ? `: ${existing.name}` : ""}.`;
  } else if (valid && existing === null) {
    hint = "New customer; no account uses this email yet.";
  }
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Customer</CardTitle>
          <CardDescription>
            The invoice and receipts go to this email. Orders from an existing
            account show in that customer's order history.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <Field hint={hint} label="Email" required>
          {(p) => (
            <TextInput
              {...p}
              autoComplete="off"
              onBlur={() => {
                if (existing?.name && !name.trim()) {
                  setName(existing.name);
                }
              }}
              onChange={(e) => setEmail(e.target.value)}
              spellCheck={false}
              type="email"
              value={email}
            />
          )}
        </Field>
        <Field label="Name" required>
          {(p) => (
            <TextInput
              {...p}
              autoComplete="off"
              onChange={(e) => setName(e.target.value)}
              value={name}
            />
          )}
        </Field>
      </CardContent>
    </Card>
  );
}

function LineRow({
  line,
  products,
  update,
  remove,
}: {
  line: LineDraft;
  products: Products;
  update: (patch: Partial<LineDraft>) => void;
  remove: () => void;
}) {
  const product = products.find((p) => p.id === line.productId);
  const variant = product?.variants.find((x) => x.id === line.variantId);
  const label = product?.title ?? "item";
  return (
    <TR>
      <TD className="min-w-56">
        <span className="block font-medium text-slate-900">
          {product?.title}
        </span>
        {product && product.variants.length > 1 ? (
          <Select
            aria-label={`Variant of ${label}`}
            className="mt-1"
            onChange={(e) => update({ variantId: e.target.value })}
            value={line.variantId}
          >
            {product.variants.map((x) => (
              <option key={x.id} value={x.id}>
                {x.title}
              </option>
            ))}
          </Select>
        ) : null}
        {variant?.stock === undefined ? null : (
          <span className="block text-slate-500 text-xs">
            {variant.stock} in stock
          </span>
        )}
      </TD>
      <TD className="w-28">
        <TextInput
          aria-label={`Quantity of ${label}`}
          className="tabular-nums"
          inputMode="numeric"
          max={MAX_LINE_QUANTITY}
          min={1}
          onChange={(e) => update({ quantity: Number(e.target.value) })}
          type="number"
          value={line.quantity}
        />
      </TD>
      <TD className="w-48">
        <Toggle
          checked={line.cents !== undefined}
          label="Custom price"
          onChange={(custom) =>
            update({ cents: custom ? (variant?.cents ?? 0) : undefined })
          }
        />
        {line.cents === undefined ? (
          <span className="mt-1 block text-slate-600 text-sm tabular-nums">
            {variant ? formatMoney(variant.cents) : ""} each
          </span>
        ) : (
          <MoneyInput
            aria-label={`Price of ${label}`}
            className="mt-1"
            onChange={(cents) => update({ cents })}
            value={line.cents}
          />
        )}
      </TD>
      <TD className="text-right">
        <Money cents={(line.cents ?? variant?.cents ?? 0) * line.quantity} />
      </TD>
      <TD className="w-12">
        <Button
          aria-label={`Remove ${label}`}
          className="h-9 w-9 px-0"
          onClick={remove}
          size="sm"
          variant="ghost"
        >
          <IconTrashCan aria-hidden="true" className="h-4 w-4" />
        </Button>
      </TD>
    </TR>
  );
}

function ItemsCard({
  products,
  lines,
  setLines,
}: {
  products: Products;
  lines: LineDraft[];
  setLines: (lines: LineDraft[]) => void;
}) {
  const [adding, setAdding] = useState("");
  const add = (product: Product) => {
    const first = product.variants.at(0);
    if (!first) {
      return;
    }
    setLines([
      ...lines,
      {
        key: crypto.randomUUID(),
        productId: product.id,
        variantId: first.id,
        quantity: 1,
      },
    ]);
  };
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Items</CardTitle>
          <CardDescription>
            Any product can be billed, including hidden and instructor-only
            ones. A custom price applies to this order only.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {lines.length ? (
          <Table className="min-w-[640px]">
            <THead>
              <tr>
                <TH>Product</TH>
                <TH>Quantity</TH>
                <TH>Price</TH>
                <TH className="text-right">Total</TH>
                <TH>
                  <span className="sr-only">Remove</span>
                </TH>
              </tr>
            </THead>
            <TBody>
              {lines.map((line) => (
                <LineRow
                  key={line.key}
                  line={line}
                  products={products}
                  remove={() =>
                    setLines(lines.filter((l) => l.key !== line.key))
                  }
                  update={(patch) =>
                    setLines(
                      lines.map((l) =>
                        l.key === line.key ? { ...l, ...patch } : l
                      )
                    )
                  }
                />
              ))}
            </TBody>
          </Table>
        ) : null}
        <div className="flex flex-wrap items-end gap-2">
          <Field className="min-w-64 flex-1" label="Add a product">
            {(p) => (
              <Select
                {...p}
                onChange={(e) => setAdding(e.target.value)}
                value={adding}
              >
                <option value="">Choose a product</option>
                {products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.title}
                    {product.active ? "" : " (hidden)"}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Button
            disabled={!adding}
            onClick={() => {
              const product = products.find((p) => p.id === adding);
              if (product) {
                add(product);
                setAdding("");
              }
            }}
            size="sm"
            variant="secondary"
          >
            <IconPlusLarge aria-hidden="true" className="h-4 w-4" />
            Add
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

const ADDRESS_FIELDS: {
  key: keyof Address;
  label: string;
  autoComplete: string;
  required?: boolean;
  wide?: boolean;
}[] = [
  {
    key: "name",
    label: "Recipient",
    autoComplete: "shipping name",
    required: true,
    wide: true,
  },
  {
    key: "line1",
    label: "Address",
    autoComplete: "shipping address-line1",
    required: true,
    wide: true,
  },
  {
    key: "line2",
    label: "Apartment, suite, etc.",
    autoComplete: "shipping address-line2",
    wide: true,
  },
  {
    key: "city",
    label: "City",
    autoComplete: "shipping address-level2",
    required: true,
  },
  {
    key: "state",
    label: "State",
    autoComplete: "shipping address-level1",
    required: true,
  },
  {
    key: "postalCode",
    label: "ZIP code",
    autoComplete: "shipping postal-code",
    required: true,
  },
  { key: "phone", label: "Phone", autoComplete: "shipping tel" },
];

const BILLING_FIELDS = new Set<keyof Address>([
  "line1",
  "line2",
  "city",
  "state",
  "postalCode",
]);

function AddressCard({
  physical,
  address,
  setAddress,
  shippingCents,
  setShippingCents,
}: {
  physical: boolean;
  address: Address;
  setAddress: (address: Address) => void;
  shippingCents: number | undefined;
  setShippingCents: (cents: number | undefined) => void;
}) {
  const fields = physical
    ? ADDRESS_FIELDS
    : ADDRESS_FIELDS.filter((field) => BILLING_FIELDS.has(field.key));
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{physical ? "Shipping" : "Billing address"}</CardTitle>
          <CardDescription>
            {physical
              ? "US addresses only."
              : "Nothing ships, but Stripe needs the buyer's address to work out sales tax. US addresses only."}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          {fields.map((field) => (
            <Field
              className={field.wide ? "sm:col-span-2" : undefined}
              key={field.key}
              label={field.label}
              required={field.required}
            >
              {(p) => (
                <TextInput
                  {...p}
                  autoComplete={
                    physical
                      ? field.autoComplete
                      : field.autoComplete.replace("shipping", "billing")
                  }
                  onChange={(e) =>
                    setAddress({ ...address, [field.key]: e.target.value })
                  }
                  value={address[field.key]}
                />
              )}
            </Field>
          ))}
        </div>
        {physical ? (
          <ShippingCharge
            setShippingCents={setShippingCents}
            shippingCents={shippingCents}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}

function ShippingCharge({
  shippingCents,
  setShippingCents,
}: {
  shippingCents: number | undefined;
  setShippingCents: (cents: number | undefined) => void;
}) {
  return (
    <fieldset className="space-y-3 border-slate-100 border-t pt-4">
      <legend className="sr-only">Shipping charge</legend>
      <Toggle
        checked={shippingCents !== undefined}
        description="Otherwise charge it later from the order, once you know the cost."
        label="Add shipping to this invoice"
        onChange={(now) => setShippingCents(now ? 0 : undefined)}
      />
      {shippingCents === undefined ? null : (
        <Field
          className="w-40"
          hint="$0.00 means free shipping."
          label="Shipping"
        >
          {(p) => (
            <MoneyInput
              {...p}
              onChange={setShippingCents}
              value={shippingCents}
            />
          )}
        </Field>
      )}
    </fieldset>
  );
}

export function NewStaffOrder() {
  const router = useRouter();
  const products = useQuery(api.shopStaffOrders.billableProducts);
  const create = useMutation(api.shopStaffOrders.createStaffOrder);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [address, setAddress] = useState(EMPTY_ADDRESS);
  const [shippingCents, setShippingCents] = useState<number | undefined>();
  const [days, setDays] = useState(14);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (products === undefined) {
    return <Skeleton className="h-96" />;
  }
  const physical = lines.some(
    (line) => products.find((p) => p.id === line.productId)?.kind === "physical"
  );
  const subtotal = lines.reduce((total, line) => {
    const variant = products
      .find((p) => p.id === line.productId)
      ?.variants.find((x) => x.id === line.variantId);
    return total + (line.cents ?? variant?.cents ?? 0) * line.quantity;
  }, 0);
  const shipping = physical ? (shippingCents ?? 0) : 0;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setSaving(true);
    const postal = {
      name: address.name,
      line1: address.line1,
      line2: address.line2.trim() || undefined,
      city: address.city,
      state: address.state,
      postalCode: address.postalCode,
      country: "US",
    };
    try {
      const id = await create({
        email,
        name,
        lines: lines.map(({ productId, variantId, quantity, cents }) => ({
          productId,
          variantId,
          quantity,
          cents,
        })),
        ...(physical
          ? {
              shippingAddress: {
                ...postal,
                phone: address.phone.trim() || undefined,
              },
            }
          : { billingAddress: { ...postal, name } }),
        shippingCents: physical ? shippingCents : undefined,
        daysUntilDue: days,
        notes: notes.trim() || undefined,
      });
      router.push(`/admin/shop/orders/${id}`);
    } catch (failure) {
      setError(errorText(failure));
      setSaving(false);
    }
  }

  return (
    <form className="space-y-6" onSubmit={submit}>
      <PageHeader
        description="Bill a customer with a Stripe invoice. Once it's paid, the order is fulfilled like a checkout order."
        eyebrow={
          <Link className="hover:underline" href="/admin/shop/orders">
            Shop · Orders
          </Link>
        }
        title="New order"
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <div className="min-w-0 space-y-6">
          <CustomerCard
            email={email}
            name={name}
            setEmail={setEmail}
            setName={setName}
          />
          <ItemsCard lines={lines} products={products} setLines={setLines} />
          {lines.length ? (
            <AddressCard
              address={address}
              physical={physical}
              setAddress={setAddress}
              setShippingCents={setShippingCents}
              shippingCents={shippingCents}
            />
          ) : null}
        </div>
        <Card className="lg:sticky lg:top-6">
          <CardHeader>
            <CardTitle>Invoice</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <dl className="space-y-1.5">
              <div className="flex justify-between gap-4 text-slate-600">
                <dt>Items</dt>
                <dd className="tabular-nums">{formatMoney(subtotal)}</dd>
              </div>
              {physical ? (
                <div className="flex justify-between gap-4 text-slate-600">
                  <dt>Shipping</dt>
                  <dd className="tabular-nums">
                    {shippingCents === undefined
                      ? "Billed later"
                      : formatMoney(shipping)}
                  </dd>
                </div>
              ) : null}
              <div className="flex justify-between gap-4 text-slate-600">
                <dt>Sales tax</dt>
                <dd>Calculated by Stripe</dd>
              </div>
              <div className="flex justify-between gap-4 border-slate-100 border-t pt-2 font-semibold text-slate-900">
                <dt>Before tax</dt>
                <dd className="tabular-nums">
                  {formatMoney(subtotal + shipping)}
                </dd>
              </div>
            </dl>
            <Field label="Payment due in (days)">
              {(p) => (
                <TextInput
                  {...p}
                  className="tabular-nums"
                  inputMode="numeric"
                  max={60}
                  min={1}
                  onChange={(e) => setDays(Number(e.target.value))}
                  type="number"
                  value={days}
                />
              )}
            </Field>
            <Field hint="Only staff see this." label="Notes">
              {(p) => (
                <TextArea
                  {...p}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={3}
                  value={notes}
                />
              )}
            </Field>
            <ResultNotice message={error} tone="danger" />
            <Button
              className="w-full"
              disabled={saving || !lines.length}
              type="submit"
            >
              {saving ? "Creating…" : "Create and send invoice"}
            </Button>
            <p className="text-slate-500 text-xs">
              We email the customer a link to Stripe's payment page. You can
              void the invoice from the order until it's paid.
            </p>
          </CardContent>
        </Card>
      </div>
    </form>
  );
}
