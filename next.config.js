const { readPageLastModified } = require("./scripts/page-last-modified");
const { blogRedirects } = require("./lib/blogRedirects.ts");

// Retired /resources/<service>-<city> pages, keyed by the city page that
// replaced them. Cities without their own page go to the nearest one.
const legacyLocationSlugs = {
  "vancouver-wa": [
    "vancouver-wa",
    "clark-county-wa",
    "hazel-dell-wa",
    "salmon-creek-wa",
    "orchards-wa",
    "battle-ground-wa",
    "ridgefield-wa",
  ],
  "camas-wa": ["camas-wa", "washougal-wa"],
  "portland-or": ["portland-metro-or"],
  "san-luis-obispo-ca": ["san-luis-obispo-ca", "pismo-beach-ca"],
};

// The retired Shopify storefront. Its URLs move to the in-house shop on the
// apex domain; anything unrecognised lands on the shop home.
const SHOPIFY_HOST = "shop.tayloredinstruction.com";
const SHOP_URL = "https://tayloredinstruction.com/shop";
const shopifyRedirects = [
  ["/product/:handle", `${SHOP_URL}/:handle`],
  ["/products/:handle", `${SHOP_URL}/:handle`],
  ["/collections/:collection/products/:handle", `${SHOP_URL}/:handle`],
  ["/collections/all", SHOP_URL],
  ["/collections/:collection", `${SHOP_URL}/category/:collection`],
  ["/search/:collection", `${SHOP_URL}/category/:collection`],
  ["/:path*", SHOP_URL],
].map(([source, destination]) => ({
  source,
  has: [{ type: "host", value: SHOPIFY_HOST }],
  destination,
  permanent: true,
}));

const convexHost = process.env.NEXT_PUBLIC_CONVEX_URL
  ? new URL(process.env.NEXT_PUBLIC_CONVEX_URL).hostname
  : undefined;

/** @type {import('next').NextConfig} */
const nextConfig = {
  env: {
    // Stamped at build: Workers report 1970 to code that runs at import time.
    COPYRIGHT_YEAR: String(new Date().getFullYear()),
    PAGE_LAST_MODIFIED: JSON.stringify(readPageLastModified()),
  },
  reactStrictMode: true,
  skipTrailingSlashRedirect: true,
  rewrites() {
    const host =
      process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com";
    const assets = host.includes("eu.")
      ? "https://eu-assets.i.posthog.com"
      : "https://us-assets.i.posthog.com";
    return [
      {
        source: "/ingest/static/:path*",
        destination: `${assets}/static/:path*`,
      },
      {
        source: "/ingest/array/:path*",
        destination: `${assets}/array/:path*`,
      },
      { source: "/ingest/:path*", destination: `${host}/:path*` },
    ];
  },
  poweredByHeader: false, // Remove X-Powered-By header for security
  compress: true, // Enable gzip compression
  cacheComponents: true, // Enable Cache Components (PPR) for Next.js 16
  partialPrefetching: false, // Preserve existing prefetch behavior during the upgrade.
  // Avoid browser source map requests (404s). Sentry receives maps via build upload.
  productionBrowserSourceMaps: false,
  experimental: {
    // The icon package's root re-exports every glyph; load only the ones used.
    optimizePackageImports: [
      "@central-icons-react/round-outlined-radius-2-stroke-2",
    ],
  },
  images: {
    // domains: ['tayloredinstruction.com', 'www.tayloredinstruction.com'], // Deprecated
    remotePatterns: [
      {
        protocol: "https",
        hostname: "tayloredinstruction.com",
      },
      {
        protocol: "https",
        hostname: "www.tayloredinstruction.com",
      },
      // Shop product images served from Convex file storage.
      {
        protocol: "https",
        hostname: "*.convex.cloud",
        pathname: "/api/storage/**",
      },
      ...(convexHost && !convexHost.endsWith(".convex.cloud")
        ? [
            {
              protocol: "https",
              hostname: convexHost,
              pathname: "/api/storage/**",
            },
          ]
        : []),
    ],
    formats: ["image/avif", "image/webp"], // Modern image formats
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048, 3840], // Responsive breakpoints
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384], // Image size options
    minimumCacheTTL: 60, // Cache images for 60 seconds minimum
  },
  // Headers for better SEO and security
  async headers() {
    const contentSecurityPolicy = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.vercel-insights.com https://*.posthog.com https://us.i.posthog.com https://us-assets.i.posthog.com https://*.sentry.io https://*.ingest.sentry.io https://*.convex.cloud https://vancouverusa.chambermaster.com https://*.cal.com https://js.stripe.com",
      "connect-src 'self' https://*.vercel-insights.com https://*.posthog.com https://us.i.posthog.com https://*.sentry.io https://*.ingest.sentry.io https://*.convex.cloud https://api.stripe.com https://*.stripe.com",
      "img-src 'self' data: blob: https:",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "frame-src 'self' https://cap.so https://www.loom.com https://*.cal.com https://js.stripe.com https://hooks.stripe.com https://*.stripe.com",
      "worker-src 'self' blob:",
    ];
    const sharedSecurityHeaders = [
      {
        key: "X-DNS-Prefetch-Control",
        value: "on",
      },
      {
        key: "X-Content-Type-Options",
        value: "nosniff",
      },
      {
        key: "Referrer-Policy",
        value: "origin-when-cross-origin",
      },
      {
        key: "Strict-Transport-Security",
        value: "max-age=31536000; includeSubDomains",
      },
      {
        key: "Cross-Origin-Opener-Policy",
        value: "same-origin",
      },
    ];
    const securityHeaders = [
      ...sharedSecurityHeaders,
      {
        key: "Content-Security-Policy",
        value: "frame-ancestors 'self'",
      },
      {
        key: "X-Frame-Options",
        value: "SAMEORIGIN",
      },
      {
        key: "Content-Security-Policy-Report-Only",
        value: contentSecurityPolicy.join("; "),
      },
    ];

    return [
      ...[
        "/instructor/sessions/:path*",
        "/admin/registrations/:path*",
        "/admin/registration-activity/:path*",
        "/registrations/:path*",
        "/registration/:path*",
        "/api/registration/:path*",
      ].map((source) => ({
        source,
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      })),
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
      // Cloudflare preview hosts must never compete with the live site in search.
      {
        source: "/(.*)",
        has: [{ type: "host", value: "(?:.+\\.)?workers\\.dev" }],
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
  async redirects() {
    return [
      ...shopifyRedirects,

      // eCards moved into the instructor shop.
      {
        source: "/ecards/:path*",
        destination: "/instructor/shop",
        permanent: true,
      },
      { source: "/ecards", destination: "/instructor/shop", permanent: true },

      // Canonical host redirect: www -> apex.
      {
        source: "/:path*",
        has: [
          {
            type: "host",
            value: "www.tayloredinstruction.com",
          },
        ],
        destination: "https://tayloredinstruction.com/:path*",
        permanent: true,
      },

      // Red Cross BLS merged into the single BLS page.
      {
        source: "/basic-life-support/:path*",
        destination: "/bls#red-cross-bls",
        permanent: true,
      },

      // Near-duplicate blog posts consolidated into the post we keep.
      ...Object.entries(blogRedirects).map(([from, to]) => ({
        source: `/blog${from}`,
        destination: `/blog${to}`,
        permanent: true,
      })),

      // Legacy WordPress feed/admin URLs.
      {
        source: "/feed/:path*",
        destination: "/",
        permanent: true,
      },
      {
        source: "/comments/feed/:path*",
        destination: "/",
        permanent: true,
      },
      {
        source: "/author/admin/:path*",
        destination: "/about",
        permanent: true,
      },
      {
        source: "/refund_returns/:path*",
        destination: "/terms",
        permanent: true,
      },
      {
        source: "/wp-json/:path*",
        destination: "/",
        permanent: true,
      },

      // Legacy commerce URLs from the previous site.
      {
        source: "/shop/cardiac-science-powerheart-g5/:path*",
        destination: "/aeds",
        permanent: true,
      },
      {
        source: "/shop/heartsaver-total-online/:path*",
        destination: "/heartsaver",
        permanent: true,
      },
      {
        source:
          "/product-category/american-heart-association/bls-provider/:path*",
        destination: "/bls",
        permanent: true,
      },
      {
        source:
          "/product-category/american-heart-association/heartsaver/:path*",
        destination: "/heartsaver",
        permanent: true,
      },
      {
        source: "/product-category/aed/zoll/:path*",
        destination: "/aeds",
        permanent: true,
      },
      {
        source: "/product-tag/instructors/:path*",
        destination: "/aha-instructor-training",
        permanent: true,
      },
      {
        source: "/product-tag/heartsine/:path*",
        destination: "/aeds",
        permanent: true,
      },

      // Retired local-SEO resource pages.
      {
        source: "/resources",
        destination: "/blog",
        permanent: true,
      },
      {
        source: "/resources/",
        destination: "/blog",
        permanent: true,
      },
      ...Object.entries(legacyLocationSlugs).map(([city, slugs]) => ({
        source: `/resources/:page(.+-(?:${slugs.join("|")}))`,
        destination: `/cpr-classes/${city}`,
        permanent: true,
      })),
      {
        source: "/cpr-classes",
        destination: "/classes",
        permanent: false,
      },
      {
        source: "/resources/aed-program-services-:city",
        destination: "/aeds",
        permanent: true,
      },
      {
        source: "/resources/bls-certification-:city",
        destination: "/bls",
        permanent: true,
      },
      {
        source: "/resources/corporate-cpr-training-:city",
        destination: "/corporate-training",
        permanent: true,
      },
      {
        source: "/resources/first-aid-cpr-aed-classes-:city",
        destination: "/first-aid-cpr-aed",
        permanent: true,
      },
      {
        source: "/resources/heartsaver-cpr-aed-:city",
        destination: "/heartsaver",
        permanent: true,
      },
      {
        source: "/resources/lifeguarding-certification-:city",
        destination: "/lifeguarding",
        permanent: true,
      },
      {
        source: "/resources/:path*",
        destination: "/classes",
        permanent: true,
      },

      // Legacy document URLs now handled via contact flow.
      {
        source: "/BLS-Fact-Sheet.pdf",
        destination: "/contact",
        permanent: true,
      },
      {
        source: "/BLS-Participant-Manual.pdf",
        destination: "/contact",
        permanent: true,
      },
      {
        source: "/First-Aid-CPR-AED-Fact-Sheet.pdf",
        destination: "/contact",
        permanent: true,
      },
      {
        source: "/First-Aid-CPR-AED-Manual.pdf",
        destination: "/contact",
        permanent: true,
      },
      {
        source: "/First-Aid-CPR-AED-Instructor-Fact-Sheet.pdf",
        destination: "/contact",
        permanent: true,
      },
      {
        source: "/First-Aid-CPR-AED-Instructor-Manual-Dec-2021.pdf",
        destination: "/contact",
        permanent: true,
      },
      {
        source: "/Practice-Teaching-Workbook.pdf",
        destination: "/contact",
        permanent: true,
      },
      {
        source: "/Lifeguarding-Fact-Sheet.pdf",
        destination: "/contact",
        permanent: true,
      },
      {
        source: "/LG-Ebook-Link-r.24.pdf",
        destination: "/contact",
        permanent: true,
      },
      {
        source: "/Instructor-Candidate-Application.pdf",
        destination: "/contact",
        permanent: true,
      },
      {
        source:
          "/wp-content/uploads/2024/12/Instructor-Candidate-Application.pdf",
        destination: "/contact",
        permanent: true,
      },
      {
        source:
          "/wp-content/uploads/2024/11/Instructor-Candidate-Application.pdf",
        destination: "/contact",
        permanent: true,
      },
      {
        source: "/wp-content/uploads/2024/09/First-Aid-CPR-AED-Fact-Sheet.pdf",
        destination: "/contact",
        permanent: true,
      },
    ];
  },
};

module.exports = nextConfig;

// Injected content via Sentry wizard below

const { withSentryConfig } = require("@sentry/nextjs/config");

const sentryOrg = process.env.SENTRY_ORG;
const sentryProject = process.env.SENTRY_PROJECT;
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN;
const sentryUploadEnabled = Boolean(
  sentryOrg && sentryProject && sentryAuthToken
);

module.exports = sentryUploadEnabled
  ? withSentryConfig(module.exports, {
      // For all available options, see:
      // https://www.npmjs.com/package/@sentry/webpack-plugin#options
      org: sentryOrg,
      project: sentryProject,
      authToken: sentryAuthToken,

      // Only print logs for uploading source maps in CI
      silent: !process.env.CI,

      // For all available options, see:
      // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

      // Upload a larger set of source maps for prettier stack traces (increases build time)
      widenClientFileUpload: true,

      // Route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
      // This can increase your server load as well as your hosting bill.
      // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
      // side errors will fail.
      tunnelRoute: "/monitoring",

      // Automatically tree-shake Sentry logger statements to reduce bundle size
      disableLogger: true,

      // Enables automatic instrumentation of Vercel Cron Monitors. (Does not yet work with App Router route handlers.)
      // See the following for more information:
      // https://docs.sentry.io/product/crons/
      // https://vercel.com/docs/cron-jobs
      automaticVercelMonitors: true,
    })
  : module.exports;
