import handler from "vinext/server/fetch-handler";

const SESSION_COOKIE =
  /(?:^|[;,]\s*)(?:__Host-)?__convexAuth(?:JWT|RefreshToken)=/;
const STATIC_FILE_TYPE =
  /^(?:image|font)\/|^text\/(?:css|javascript)|^application\/javascript/;

type Assets = { fetch: (request: Request) => Promise<Response> };

/**
 * Cloudflare's own 404 for a build file carries the file's one-year cache
 * header. A browser that asks while a deploy is still spreading would remember
 * that the file is missing and keep failing after it arrives.
 */
const fetchBuildFile = async (request: Request, assets: Assets) => {
  const response = await assets.fetch(request);
  return response.status === 404
    ? new Response(null, {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      })
    : response;
};

/**
 * Signed-in responses can carry the visitor's session token: in the page, in
 * the data fetched for a client navigation, or in a refreshed session cookie.
 * vinext does not mark all of them uncacheable, so every one is marked here,
 * outside the app, where no route can opt out.
 */
const withPrivateSession = (request: Request, response: Response) => {
  const setsSession = response.headers
    .getSetCookie()
    .some((cookie) => SESSION_COOKIE.test(cookie));
  const isSignedIn = SESSION_COOKIE.test(request.headers.get("Cookie") ?? "");
  const isStaticFile = STATIC_FILE_TYPE.test(
    response.headers.get("Content-Type") ?? ""
  );
  if (!(setsSession || (isSignedIn && !isStaticFile))) {
    return response;
  }
  const privateResponse = new Response(response.body, response);
  privateResponse.headers.set("Cache-Control", "private, no-store");
  privateResponse.headers.delete("CDN-Cache-Control");
  privateResponse.headers.delete("Cloudflare-CDN-Cache-Control");
  return privateResponse;
};

export default {
  ...handler,
  async fetch(request: Request, env: { ASSETS?: Assets }, ctx: unknown) {
    const { pathname } = new URL(request.url);
    if (env.ASSETS && pathname.startsWith("/_next/static/")) {
      return fetchBuildFile(request, env.ASSETS);
    }
    return withPrivateSession(request, await handler.fetch(request, env, ctx));
  },
};
