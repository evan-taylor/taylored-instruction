import { MAX_CART_LINES, MAX_LINE_QUANTITY } from "./domain";

export type CartLine = {
  productId: string;
  variantId: string;
  quantity: number;
};

function clampQuantity(quantity: number) {
  return Math.min(MAX_LINE_QUANTITY, Math.max(1, Math.trunc(quantity)));
}

function isLine(value: unknown): value is CartLine {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const line = value as Record<string, unknown>;
  return (
    typeof line.productId === "string" &&
    line.productId.length > 0 &&
    typeof line.variantId === "string" &&
    line.variantId.length > 0 &&
    typeof line.quantity === "number" &&
    Number.isFinite(line.quantity)
  );
}

/** Lines from stored JSON; anything malformed is dropped rather than trusted. */
export function parseCart(raw: string | null): CartLine[] {
  if (!raw) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed
    .filter(isLine)
    .slice(0, MAX_CART_LINES)
    .map((line) => ({
      productId: line.productId,
      variantId: line.variantId,
      quantity: clampQuantity(line.quantity),
    }));
}

export function addLine(lines: CartLine[], added: CartLine): CartLine[] {
  const existing = lines.find(
    (line) =>
      line.productId === added.productId && line.variantId === added.variantId
  );
  if (existing) {
    return lines.map((line) =>
      line === existing
        ? { ...line, quantity: clampQuantity(line.quantity + added.quantity) }
        : line
    );
  }
  if (lines.length >= MAX_CART_LINES) {
    return lines;
  }
  return [...lines, { ...added, quantity: clampQuantity(added.quantity) }];
}

export function setLineQuantity(
  lines: CartLine[],
  target: Pick<CartLine, "productId" | "variantId">,
  quantity: number
): CartLine[] {
  return lines.map((line) =>
    line.productId === target.productId && line.variantId === target.variantId
      ? { ...line, quantity: clampQuantity(quantity) }
      : line
  );
}

/** Moves a line's quantity by delta from the cart as stored, so rapid clicks all count. */
export function changeLineQuantity(
  lines: CartLine[],
  target: Pick<CartLine, "productId" | "variantId">,
  delta: number
): CartLine[] {
  const line = lines.find(
    (candidate) =>
      candidate.productId === target.productId &&
      candidate.variantId === target.variantId
  );
  return line ? setLineQuantity(lines, target, line.quantity + delta) : lines;
}

export function removeLine(
  lines: CartLine[],
  target: Pick<CartLine, "productId" | "variantId">
): CartLine[] {
  return lines.filter(
    (line) =>
      !(
        line.productId === target.productId &&
        line.variantId === target.variantId
      )
  );
}

type QuotedLine = CartLine & { cents: number; problem?: string };

/**
 * The last server quote shown against the cart as it is now: quantities and the
 * subtotal follow the cart at once, while prices and problems stay from the
 * quote until a fresh one arrives. Lines the quote hasn't priced yet are left out.
 */
export function quoteForCart<Line extends QuotedLine>(
  quote: { lines: Line[] },
  lines: CartLine[]
) {
  const quantities = new Map(
    lines.map((line) => [`${line.productId}:${line.variantId}`, line.quantity])
  );
  const shown = quote.lines.flatMap((line) => {
    const quantity = quantities.get(`${line.productId}:${line.variantId}`);
    return quantity === undefined ? [] : [{ ...line, quantity }];
  });
  const current =
    shown.length === lines.length &&
    shown.length === quote.lines.length &&
    shown.every(
      (line, index) => line.quantity === quote.lines[index]?.quantity
    );
  return {
    lines: shown,
    subtotal: shown.reduce(
      (sum, line) => (line.problem ? sum : sum + line.cents * line.quantity),
      0
    ),
    current,
  };
}

export function itemCount(lines: Pick<CartLine, "quantity">[]) {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}
