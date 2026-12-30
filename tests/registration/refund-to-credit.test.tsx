// @vitest-environment jsdom

import { type FunctionReference, getFunctionName } from "convex/server";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RefundToCreditButton } from "@/components/registration/refund-to-credit";
import { defaultExpiryDate } from "@/shared/registration/credit";

const refund = vi.fn((_args: Record<string, unknown>) =>
  Promise.resolve({ cents: 10_000, code: "TI-7K2M-9XQD", canceled: 1 })
);

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: () => Promise.resolve(10_000) }),
  useMutation: (ref: FunctionReference<"mutation">) =>
    getFunctionName(ref) === "registrationCredits:refundToCredit"
      ? refund
      : vi.fn(),
  useQuery: () => [
    {
      _id: "seat1",
      state: "active",
      name: "Pat Doe",
      email: "pat@example.test",
    },
  ],
}));
vi.mock("@/components/registration/reason-dialog", () => ({
  ReasonDialog: ({
    open,
    children,
    onConfirm,
  }: {
    open: boolean;
    children: ReactNode;
    onConfirm: (reason: string) => Promise<void>;
  }) =>
    open ? (
      <div>
        {children}
        <button onClick={() => onConfirm("Can't attend")} type="button">
          Confirm
        </button>
      </div>
    ) : null,
}));

const order = {
  _id: "order1",
  purchaser: "pat@example.test",
  total: 10_000,
  refunded: 0,
  refundReserved: 0,
  status: "settled",
  seats: [],
} as unknown as Parameters<typeof RefundToCreditButton>[0]["order"];

let container: HTMLDivElement;
let root: Root;

const click = async (target: HTMLElement | undefined) => {
  if (!target) {
    throw new Error("Control missing");
  }
  await act(async () => {
    target.click();
    await Promise.resolve();
  });
};
const button = (name: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === name);
const expiresToggle = () =>
  [...container.querySelectorAll("label")].find((label) =>
    label.textContent?.startsWith("Expires")
  );

beforeEach(async () => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <RefundToCreditButton
        label="Refund as credit"
        onDone={vi.fn()}
        order={order}
        size="sm"
      />
    )
  );
  await click(button("Refund as credit"));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  refund.mockClear();
});

it("gives refund credit no expiration unless staff add one", async () => {
  expect(container.querySelector('input[type="date"]')).toBeNull();
  expect(container.textContent).toContain("This credit never expires.");
  await click(button("Confirm"));
  expect(refund.mock.calls[0]?.[0]).toMatchObject({ expires: null });
});

it("sends the date once staff turn expiration on", async () => {
  await click(expiresToggle());
  await click(button("Confirm"));
  expect(refund.mock.calls[0]?.[0]).toMatchObject({
    expires: defaultExpiryDate(),
  });
});
