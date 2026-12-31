import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const TOKEN_URL = "https://token.example.test/?run=1";
const LOGIN_PATH = "/v1/auth/oidc-auth/login";
const VALUES: Record<string, Record<string, string>> = {
  "/build": { SENTRY_AUTH_TOKEN: "sentry-mock", SENTRY_ORG: "" },
  "/ci": { CONVEX_DEPLOY_KEY: "prod:example|50%\nsecond-line" },
};

const OUTPUTS =
  /^SENTRY_AUTH_TOKEN<<(\S+)\nsentry-mock\n\1\nCONVEX_DEPLOY_KEY<<(\S+)\nprod:example\|50%\nsecond-line\n\2\n$/;

const request = vi.fn();
let folder = "";
let printed = "";
let outputWhileMasking = "";

const output = () => {
  try {
    return readFileSync(join(folder, "output"), "utf8");
  } catch {
    return "";
  }
};
const read = () => import("../../scripts/infisical-secrets");
const respond = (url: string) => {
  if (url === TOKEN_URL) {
    return Response.json({ value: "jwt-mock" });
  }
  if (url.endsWith(LOGIN_PATH)) {
    return Response.json({ accessToken: "access-mock" });
  }
  const values = VALUES[new URL(url).searchParams.get("secretPath") ?? ""];
  return Response.json({
    secrets: Object.entries(values).map(([secretKey, secretValue]) => ({
      secretKey,
      secretValue,
    })),
  });
};

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  folder = mkdtempSync(join(tmpdir(), "infisical-"));
  printed = "";
  outputWhileMasking = "";
  vi.stubEnv("ACTIONS_ID_TOKEN_REQUEST_URL", TOKEN_URL);
  vi.stubEnv("ACTIONS_ID_TOKEN_REQUEST_TOKEN", "request-mock");
  vi.stubEnv("GITHUB_OUTPUT", join(folder, "output"));
  vi.stubEnv("INFISICAL_MACHINE_IDENTITY_ID", "identity-mock");
  vi.stubGlobal("fetch", request);
  request.mockImplementation((url: string) => Promise.resolve(respond(url)));
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    if (String(text).startsWith("::add-mask::")) {
      outputWhileMasking += output();
    }
    printed += text;
    return true;
  });
});

afterEach(() => {
  rmSync(folder, { recursive: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("masks every value, then passes them on by name", async () => {
  await read();
  expect(printed).toBe(
    "::add-mask::sentry-mock\n::add-mask::prod:example|50%25%0Asecond-line\nRead SENTRY_AUTH_TOKEN, CONVEX_DEPLOY_KEY.\n"
  );
  // Every value must be hidden before any of them can be used.
  expect(outputWhileMasking).toBe("");
  expect(output()).toMatch(OUTPUTS);
});

it("reads only prod /build and /ci in the deploy project", async () => {
  await read();
  const reads = request.mock.calls
    .map(([url]) => new URL(url))
    .filter((url) => url.pathname.endsWith("/secrets"));
  expect(
    reads.map(({ searchParams }) => [
      searchParams.get("projectId"),
      searchParams.get("environment"),
      searchParams.get("secretPath"),
    ])
  ).toEqual([
    ["c9eb0d88-a86a-4368-875b-476c43fc69fd", "prod", "/build"],
    ["c9eb0d88-a86a-4368-875b-476c43fc69fd", "prod", "/ci"],
  ]);
});

it("reports a refused login without retrying", async () => {
  request.mockImplementation((url: string) =>
    Promise.resolve(
      url.endsWith(LOGIN_PATH)
        ? Response.json({ message: "subject not allowed" }, { status: 403 })
        : respond(url)
    )
  );
  await expect(read()).rejects.toThrow(
    "Infisical login failed: 403 subject not allowed"
  );
  expect(request).toHaveBeenCalledTimes(2);
  expect(output()).toBe("");
});

it("retries when Infisical is briefly down", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 });
  let failures = 2;
  request.mockImplementation((url: string) => {
    if (url.endsWith(LOGIN_PATH) && failures > 0) {
      failures -= 1;
      return Promise.resolve(Response.json({}, { status: 504 }));
    }
    return Promise.resolve(respond(url));
  });
  await read();
  expect(output()).toContain("CONVEX_DEPLOY_KEY");
});

it("names the missing identity before calling anything", async () => {
  vi.stubEnv("INFISICAL_MACHINE_IDENTITY_ID", "");
  await expect(read()).rejects.toThrow("INFISICAL_MACHINE_IDENTITY_ID");
  expect(request).not.toHaveBeenCalled();
});
