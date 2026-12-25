import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { signInProvider } from "@mango/db/auth/switch";
import { EMAIL_LINK_HEADERS, securityHeaders } from "./lib/security-headers";

// The sign-in switch, checked as the config loads: a wrong value of
// NEXT_PUBLIC_MW_SIGN_IN fails the build, not the first request (Neon step
// 4.4, carried fix d). It throws for anything but unset, "supabase" or
// "better-auth".
signInProvider(process.env.NEXT_PUBLIC_MW_SIGN_IN);

const nextConfig: NextConfig = {
  // Shared workspace packages ship TypeScript source (no build step).
  transpilePackages: ["@mango/core", "@mango/db"],
  cacheComponents: true,
  partialPrefetching: true,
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
      // After the rule for every page: the later value holds.
      { source: "/auth/confirm", headers: EMAIL_LINK_HEADERS },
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
