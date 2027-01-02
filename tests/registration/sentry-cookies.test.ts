import { expect, it, vi } from "vitest";

const sentry = vi.hoisted(() => ({ init: vi.fn() }));

vi.mock("@sentry/nextjs", () => sentry);

it.each([
  ["server", () => import("../../sentry.server.config")],
  ["edge", () => import("../../sentry.edge.config")],
])("keeps cookies out of %s error reports", async (_, load) => {
  sentry.init.mockReset();
  await load();
  expect(sentry.init).toHaveBeenCalledWith(
    expect.objectContaining({
      dataCollection: expect.objectContaining({ cookies: false }),
    })
  );
});
