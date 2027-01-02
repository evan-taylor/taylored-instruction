// This file configures the initialization of Sentry on the server.
// The config you add here will be used whenever the server handles a request.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import { init } from "@sentry/nextjs";
import { isPrivateRegistrationUrl } from "./shared/registration/privacy";

init({
  traceLifecycle: "static",
  beforeSend: (event) =>
    isPrivateRegistrationUrl(event.request?.url) ? null : event,
  beforeSendTransaction: (event) =>
    isPrivateRegistrationUrl(event.request?.url) ? null : event,
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,

  // Define how likely traces are sampled. Adjust this value in production, or use tracesSampler for greater control.
  tracesSampleRate: 1,

  // Preserve user context without enabling v11's new payload collection defaults.
  // Cookies stay out: Sentry's filter does not recognize the order hand-off cookie.
  dataCollection: {
    userInfo: true,
    cookies: false,
    httpHeaders: { request: true, response: false },
    urlQueryParams: true,
    httpBodies: ["incomingRequest"],
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    graphQL: { document: true, variables: false },
    genAI: { inputs: false, outputs: false },
  },
});
