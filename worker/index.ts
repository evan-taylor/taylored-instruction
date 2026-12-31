import handler from "vinext/server/fetch-handler";

const SESSION_COOKIE =
  /(?:^|[;,]\s*)(?:__Host-)?__convexAuth(?:JWT|RefreshToken)=/;
const STATIC_FILE_TYPE =
  /^(?:image|font)\/|^text\/(?:css|javascript)|^application\/javascript/;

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
  async fetch(request: Request, env: unknown, ctx: unknown) {
    return withPrivateSession(request, await handler.fetch(request, env, ctx));
  },
};
