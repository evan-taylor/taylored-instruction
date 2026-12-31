import { expect, test } from "@playwright/test";

const LOGIN_URL = /\/login/u;
const SUCCESS_URL = /\/registration\/success/u;
const PORTAL_URL = /\/registrations$/u;

test("public discovery excludes private sessions and shows the default material price", async ({
  page,
}) => {
  await page.goto("/classes");
  await expect(
    page.getByRole("link", {
      name: "Blended CPR public test session",
      exact: true,
    })
  ).toBeVisible();
  await expect(page.getByText("$130.00 per attendee")).toBeVisible();
  await expect(page.getByText("Blended CPR private test session")).toHaveCount(
    0
  );
  await expect(page.getByText("Blended CPR admin test session")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Calendar view", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "List view", exact: true })
  ).toBeVisible();
});
test("per-attendee waivers and optional selections update the itemized estimate", async ({
  page,
}) => {
  await page.goto("/s/registration-test-public");
  await page
    .getByRole("button", { name: "I am registering others", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "First name", exact: true })
    .fill("Safe");
  await page
    .getByRole("textbox", { name: "Last name", exact: true })
    .fill("Test Student");
  await page
    .getByRole("textbox", { name: "Email", exact: true })
    .fill("student@example.test");
  await page
    .getByLabel("I accept the course participation policy (required)")
    .check();
  await expect(
    page
      .getByRole("complementary")
      .locator("p", { hasText: "Estimated total" })
      .getByText("$130.00", { exact: true })
  ).toBeVisible();
  await page.getByLabel("I already have this material").check();
  await expect(
    page
      .getByRole("complementary")
      .locator("p", { hasText: "Estimated total" })
      .getByText("$110.00", { exact: true })
  ).toBeVisible();
  await page.getByRole("checkbox", { name: "Practice guide" }).check();
  await expect(
    page
      .getByRole("complementary")
      .locator("p", { hasText: "Estimated total" })
      .getByText("$125.00", { exact: true })
  ).toBeVisible();
});
test("free checkout completes without a card and the success page reads backend status", async ({
  page,
}) => {
  await page.goto("/s/registration-test-free");
  await page
    .getByRole("textbox", { name: "Your first name", exact: true })
    .fill("Safe");
  await page
    .getByRole("textbox", { name: "Your last name", exact: true })
    .fill("Test Buyer");
  await page
    .getByRole("textbox", { name: "Your email", exact: true })
    .fill(`buyer-${crypto.randomUUID()}@example.test`);
  await expect(
    page.getByRole("button", { name: "I am registering myself", exact: true })
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("textbox", { name: "First name", exact: true })
  ).toHaveCount(0);
  await page
    .getByRole("checkbox", {
      name: "I have read and agree to the Cancellation Policy",
      exact: true,
    })
    .check();
  await page
    .getByRole("complementary")
    .getByRole("button", {
      name: "Continue to payment",
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(SUCCESS_URL);
  await expect(
    page.getByText(
      "Your registration is confirmed. Check your email for access instructions."
    )
  ).toBeVisible();
});
test("the portal asks visitors to sign in with the same code flow as staff", async ({
  page,
}) => {
  await page.goto("/registrations");
  await expect(page).toHaveURL(PORTAL_URL);
  await expect(
    page.getByRole("heading", { name: "Sign in to see your registrations" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Email me a sign-in code", exact: true })
  ).toBeVisible();
  await page.goto("/registrations/access");
  await expect(page.getByText("404", { exact: true })).toBeVisible();
});
test("existing login and contact routes still render without sending email", async ({
  page,
}) => {
  await page.goto("/login");
  await expect(
    page.getByRole("button", { name: "Email me a sign-in code", exact: true })
  ).toBeVisible();
  await page.goto("/contact");
  await expect(
    page.getByRole("heading", { name: "Contact us", exact: true })
  ).toBeVisible();
  await page.goto("/instructor/shop");
  await expect(page).toHaveURL(LOGIN_URL);
});

test("self-registration reuses purchaser details and switching modes preserves attendee inputs", async ({
  page,
}) => {
  await page.goto("/s/registration-test-public");
  await page
    .getByRole("textbox", { name: "Your first name", exact: true })
    .fill("Self");
  await page
    .getByRole("textbox", { name: "Your last name", exact: true })
    .fill("Student");
  await page
    .getByRole("textbox", { name: "Your email", exact: true })
    .fill("self@example.test");
  await expect(
    page.getByRole("textbox", { name: "First name", exact: true })
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "I am registering others", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "First name", exact: true })
    .fill("Other");
  await page
    .getByRole("textbox", { name: "Last name", exact: true })
    .fill("Student");
  await page
    .getByRole("textbox", { name: "Email", exact: true })
    .fill("other@example.test");
  await page
    .getByRole("button", { name: "I am registering myself", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Your first name", exact: true })
  ).toHaveValue("Self");
  await expect(
    page.getByRole("textbox", { name: "First name", exact: true })
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "I am registering others", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "First name", exact: true })
  ).toHaveValue("Other");
});

/** True when the control, its label, and its error sit between the sticky bars. */
function clearOfBars(control: Element) {
  const describedBy = control.getAttribute("aria-describedby")?.split(" ");
  const error = describedBy?.find((id) => id.endsWith("-error"));
  const parts = [
    control,
    document.querySelector(`label[for="${control.id}"]`),
    error ? document.getElementById(error) : null,
  ].flatMap((part) => (part ? [part.getBoundingClientRect()] : []));
  const header = document.querySelector("header")?.getBoundingClientRect();
  const bar = document
    .querySelector("form > .sticky.bottom-0")
    ?.getBoundingClientRect();
  const top = header?.bottom ?? 0;
  const bottom = bar?.height ? bar.top : window.innerHeight;
  return parts.every((part) => part.top >= top && part.bottom <= bottom);
}

for (const [name, value] of [
  ["Your first name", ""],
  ["Your email", ""],
  ["Your phone", ""],
  ["Your phone", "555"],
  ["I accept the course participation policy (required)", null],
  ["I have read and agree to the Cancellation Policy", null],
] as const) {
  test(`a failed submit shows "${name}" (${value || "missing"}) clear of the sticky bars`, async ({
    page,
  }) => {
    await page.goto("/s/registration-test-public", {
      waitUntil: "networkidle",
    });
    const textbox = (label: string) =>
      page.getByRole("textbox", { name: label, exact: true });
    const checkbox = (label: string) =>
      page.getByRole("checkbox", { name: label, exact: true });
    await textbox("Your first name").fill("Safe");
    await textbox("Your last name").fill("Test Buyer");
    await textbox("Your email").fill("buyer@example.test");
    await textbox("Your phone").fill("(503) 555-0123");
    await checkbox(
      "I accept the course participation policy (required)"
    ).check();
    await checkbox("I have read and agree to the Cancellation Policy").check();
    const control = value === null ? checkbox(name) : textbox(name);
    if (value === null) {
      await control.uncheck();
    } else {
      await control.fill(value);
    }
    await page
      .getByRole("complementary")
      .getByRole("button", { name: "Continue to payment", exact: true })
      .click();
    await expect(control).toBeFocused();
    await expect.poll(() => control.evaluate(clearOfBars)).toBe(true);
  });
}
