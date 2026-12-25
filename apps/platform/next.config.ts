import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { signInProvider } from "@mango/db/auth/switch";
import { FILE_CONTENT_POLICY, DRIVE_RETURN_REFERRER, DRIVE_RETURN_ROUTE, FILE_ROUTE, securityHeaders } from "./lib/security-headers";

// The sign-in switch, checked as the config loads: a wrong value of
// NEXT_PUBLIC_MW_SIGN_IN fails the build, not the first request (Neon step
// 4.4, carried fix d). It throws for anything but unset, "supabase" or
// "better-auth".
signInProvider(process.env.NEXT_PUBLIC_MW_SIGN_IN);

const nextConfig: NextConfig = {
  // The build type-checks what the site ships. With every test in it the check
  // needed more than the 2 GB Netlify's build has (25 Dec 2026); npm run
  // typecheck, in CI, checks every file (tests/build-typecheck.test.ts).
  typescript: { tsconfigPath: "tsconfig.build.json" },
  // Shared workspace packages ship TypeScript source (no build step).
  transpilePackages: ["@mango/booking", "@mango/core", "@mango/db", "@mango/payments"],
  // The papers' PDF library reads files of its own: run it from
  // node_modules, not from a bundle.
  serverExternalPackages: ["pdfkit"],
  // Nothing imports the papers' fonts (lib/papers/fonts.ts reads them), so
  // say which routes need them beside the server's code: the sample, and
  // the route that sends a paper (/[tenant]/papers/[id]/pdf, part 2.1).
  outputFileTracingIncludes: {
    "/api/papers/*": ["./assets/fonts/**/*"],
    "/*/papers/*/pdf": ["./assets/fonts/**/*"],
  },
  // Price lists moved from Products to Settings in stage D6: old links and
  // bookmarks keep working.
  async redirects() {
    return [
      {
        source: "/:tenant/products/price-lists",
        destination: "/:tenant/settings/price-lists",
        permanent: false,
      },
      {
        source: "/:tenant/products/price-lists/:rest*",
        destination: "/:tenant/settings/price-lists/:rest*",
        permanent: false,
      },
    ];
  },
  // Sent with every response: lib/security-headers.ts says what and why.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders({
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          development: process.env.NODE_ENV === "development",
        }),
      },
      // A stored file: the stricter policy, after the one above (the later wins).
      {
        source: FILE_ROUTE,
        headers: [{ key: "Content-Security-Policy", value: FILE_CONTENT_POLICY }],
      },
      // Google's return address, with a code and a state in it: no referrer at all.
      {
        source: DRIVE_RETURN_ROUTE,
        headers: [{ key: "Referrer-Policy", value: DRIVE_RETURN_REFERRER }],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

export default withNextIntl(nextConfig);
