import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import proxy from "../../proxy";

const state = vi.hoisted(() => ({ request: null as NextRequest | null }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: () => state.request?.cookies,
  headers: () => state.request?.headers,
}));

const JWT_COOKIE = "__Host-__convexAuthJWT";
const REFRESH_COOKIE = "__Host-__convexAuthRefreshToken";
const TOKEN_LIFETIME_SECONDS = 3600;
const ALMOST_EXPIRED_SECONDS = 5;

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const jwtExpiringIn = (seconds: number) => {
  const exp = Math.floor(Date.now() / 1000) + seconds;
  return `${encode({ alg: "RS256" })}.${encode({ iat: exp - TOKEN_LIFETIME_SECONDS, exp })}.signature`;
};

const refreshed = {
  token: jwtExpiringIn(TOKEN_LIFETIME_SECONDS),
  refreshToken: "new-refresh-token",
};

/** Answers the proxy's two Convex calls: the refresh and the signed-in check. */
const stubConvex = (tokens: typeof refreshed | null) => {
  vi.stubGlobal("fetch", (input: string | URL | Request) => {
    const isRefresh = String(input).endsWith("/api/action");
    return Promise.resolve(
      Response.json({
        status: "success",
        value: isRefresh ? { tokens } : tokens !== null,
        logLines: [],
      })
    );
  });
};

const visit = async (path: string) => {
  const request = new NextRequest(`https://example.test${path}`, {
    headers: {
      accept: "text/html",
      cookie: `${JWT_COOKIE}=${jwtExpiringIn(ALMOST_EXPIRED_SECONDS)}; ${REFRESH_COOKIE}=old-refresh-token`,
      host: "example.test",
    },
  });
  state.request = request;
  const response = await proxy(request, {} as Parameters<typeof proxy>[1]);
  if (!response) {
    throw new Error("The proxy returned no response");
  }
  return response;
};

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://backend.example.test");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([
  ["/login", 307, "/my-account"],
  ["/login?redirectTo=%2Fclasses", 307, "/classes"],
  ["/bls?amp=1", 308, "/bls"],
])("redirects %s while refreshing the session", async (path, status, to) => {
  stubConvex(refreshed);
  const response = await visit(path);

  expect(response.status).toBe(status);
  expect(response.headers.get("location")).toBe(`https://example.test${to}`);
  expect(response.headers.has("x-middleware-next")).toBe(false);
  const cookies = response.headers.getSetCookie().join("\n");
  expect(cookies).toContain(`${JWT_COOKIE}=${refreshed.token}`);
  expect(cookies).toContain(`${REFRESH_COOKIE}=${refreshed.refreshToken}`);
});

it("redirects to login and clears the cookies once the session has ended", async () => {
  stubConvex(null);
  const response = await visit("/my-account");

  expect(response.status).toBe(307);
  expect(response.headers.get("location")).toBe("https://example.test/login");
  expect(response.headers.getSetCookie().join("\n")).toContain(
    `${JWT_COOKIE}=;`
  );
});

it("still renders the page with the refreshed session when nothing redirects", async () => {
  stubConvex(refreshed);
  const response = await visit("/bls");

  expect(response.status).toBe(200);
  expect(response.headers.get("x-middleware-next")).toBe("1");
  expect(response.headers.get("x-middleware-request-cookie")).toContain(
    refreshed.token
  );
  expect(response.headers.getSetCookie().join("\n")).toContain(
    `${JWT_COOKIE}=${refreshed.token}`
  );
});
