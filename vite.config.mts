import { cloudflare } from "@cloudflare/vite-plugin";
import { sentryVitePlugin } from "@sentry/bundler-plugins/vite";
import { kvDataAdapter } from "@vinext/cloudflare/cache/kv-data-adapter";
import { imagesOptimizer } from "@vinext/cloudflare/images/images-optimizer";
import vinext from "vinext";
import { defineConfig } from "vite";

const {
  SENTRY_AUTH_TOKEN: authToken,
  SENTRY_ORG: org,
  SENTRY_PROJECT: project,
} = process.env;
const uploadSourceMaps = Boolean(authToken && org && project);

/** Cloudflare Workers build. Vercel keeps building with `next build`. */
export default defineConfig({
  // Hidden: the maps go to Sentry, and the bundles do not point at them.
  build: { sourcemap: uploadSourceMaps && "hidden" },
  plugins: [
    vinext({
      cache: { data: kvDataAdapter() },
      images: { optimizer: imagesOptimizer() },
    }),
    cloudflare({
      viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
    }),
    uploadSourceMaps &&
      sentryVitePlugin({
        authToken,
        org,
        project,
        telemetry: false,
        // dist/client is public, so no map may outlive the upload.
        sourcemaps: { filesToDeleteAfterUpload: "dist/**/*.map" },
      }),
  ],
});
