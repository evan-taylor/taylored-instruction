import { expect, it } from "vitest";
import {
  loginHref,
  oauthReturnUrl,
  safeRedirectPath,
  signedInDestination,
} from "../../shared/authRedirect";

it("accepts same-origin paths with their query and hash", () => {
  expect(safeRedirectPath("/instructor/shop")).toBe("/instructor/shop");
  expect(safeRedirectPath("/instructor/shop?x=y&z=1")).toBe(
    "/instructor/shop?x=y&z=1"
  );
  expect(safeRedirectPath("/instructor/shop/bls-ecard#buy")).toBe(
    "/instructor/shop/bls-ecard#buy"
  );
  expect(safeRedirectPath("/registrations?q=a%20b")).toBe(
    "/registrations?q=a%20b"
  );
  expect(safeRedirectPath("/")).toBe("/");
  expect(safeRedirectPath("/instructor/shop?x=50%25")).toBe(
    "/instructor/shop?x=50%25"
  );
  expect(safeRedirectPath("/instructor/shop?x=50%")).toBe(
    "/instructor/shop?x=50%"
  );
  expect(safeRedirectPath("/instructor/shop?q=caf%C3%A9")).toBe(
    "/instructor/shop?q=caf%C3%A9"
  );
});

it("rejects anything that could leave the site", () => {
  for (const value of [
    "",
    "instructor/shop",
    "//evil.example",
    "///evil.example",
    "/\\evil.example",
    "\\\\evil.example",
    "https://evil.example",
    "javascript:alert(1)",
    "  /instructor/shop",
    "/\t/evil.example",
    "/\n/evil.example",
    "/%2Fevil.example",
    "/%2fevil.example",
    "%2F%2Fevil.example",
    "/%5Cevil.example",
    "/%252F%252Fevil.example",
    "/%25252F%25252Fevil.example",
    "/%2525252F%2525252Fevil.example",
    "/%09/evil.example",
    `/${"a".repeat(3000)}`,
  ]) {
    expect(safeRedirectPath(value), value).toBeNull();
  }
  expect(safeRedirectPath(undefined)).toBeNull();
  expect(safeRedirectPath(null)).toBeNull();
  expect(safeRedirectPath(["/instructor/shop"])).toBeNull();
});

it("never sends people back to the login page", () => {
  expect(safeRedirectPath("/login")).toBeNull();
  expect(safeRedirectPath("/login?redirectTo=/instructor/shop")).toBeNull();
  expect(safeRedirectPath("/login/")).toBeNull();
  expect(safeRedirectPath("/login-help")).toBe("/login-help");
});

it("falls back to My account when the destination is missing or unsafe", () => {
  expect(signedInDestination(null)).toBe("/my-account");
  expect(signedInDestination("//evil.example")).toBe("/my-account");
  expect(signedInDestination("/login")).toBe("/my-account");
  expect(signedInDestination("/instructor/shop?x=y")).toBe(
    "/instructor/shop?x=y"
  );
});

it("builds login links that round-trip the destination", () => {
  const href = loginHref("/instructor/shop?x=y&z=1");
  expect(href).toBe("/login?redirectTo=%2Finstructor%2Fshop%3Fx%3Dy%26z%3D1");
  const parsed = new URL(href, "https://tayloredinstruction.com");
  expect(parsed.pathname).toBe("/login");
  expect(signedInDestination(parsed.searchParams.get("redirectTo"))).toBe(
    "/instructor/shop?x=y&z=1"
  );
});

it("uses a plain login link when there is nothing to return to", () => {
  expect(loginHref("/my-account")).toBe("/login");
  expect(loginHref("/login?redirectTo=/admin")).toBe("/login");
  expect(loginHref("//evil.example")).toBe("/login");
  expect(loginHref(null)).toBe("/login");
});

it("returns OAuth sign-ins only to safe paths on the site", () => {
  expect(
    oauthReturnUrl("https://tayloredinstruction.com/", "/instructor/shop?x=y")
  ).toBe("https://tayloredinstruction.com/instructor/shop?x=y");
  expect(() =>
    oauthReturnUrl("https://tayloredinstruction.com", "//evil.example")
  ).toThrow("Invalid redirectTo");
  expect(() =>
    oauthReturnUrl("https://tayloredinstruction.com", "https://evil.example")
  ).toThrow("Invalid redirectTo");
  expect(() => oauthReturnUrl(undefined, "/instructor/shop")).toThrow(
    "SITE_URL is not set"
  );
});
