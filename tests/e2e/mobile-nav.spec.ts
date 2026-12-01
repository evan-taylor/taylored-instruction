import { expect, type Page, test } from "@playwright/test";

const SHORT_PHONE = { width: 375, height: 667 };
const DESKTOP = { width: 1280, height: 800 };

const openMenuWithLongSection = async (page: Page) => {
  await page.getByRole("button", { name: "Open menu" }).click();
  const menu = page.locator("#mobile-menu");
  await menu.getByRole("button", { name: "Classes", exact: true }).click();
  return menu;
};

for (const [header, path] of [
  ["marketing", "/"],
  ["app", "/registrations"],
] as const) {
  test.describe(`${header} header mobile menu`, () => {
    test.beforeEach(async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "mobile", "Mobile menu only");
      await page.setViewportSize(SHORT_PHONE);
      await page.goto(path);
    });

    test("scrolls inside itself while the page stays still", async ({
      page,
    }) => {
      const menu = await openMenuWithLongSection(page);
      const register = menu.getByRole("link", { name: "Register now" });
      await expect(register).not.toBeInViewport();

      await page.mouse.move(SHORT_PHONE.width / 2, SHORT_PHONE.height - 80);
      await page.mouse.wheel(0, 3000);

      await expect(register).toBeInViewport();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    });

    test("closes on Escape and returns focus to the toggle", async ({
      page,
    }) => {
      await openMenuWithLongSection(page);
      await page.keyboard.press("Escape");

      const toggle = page.getByRole("button", { name: "Open menu" });
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(toggle).toBeFocused();
    });

    test("unlocks page scrolling past the desktop breakpoint", async ({
      page,
    }) => {
      await openMenuWithLongSection(page);
      await page.setViewportSize(DESKTOP);

      await expect(page.locator("#mobile-menu")).toHaveAttribute("inert", "");
      await page.mouse.wheel(0, 400);
      await expect
        .poll(() => page.evaluate(() => window.scrollY))
        .toBeGreaterThan(0);
    });
  });
}
