import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_BUILD_TIME: new Date().toISOString(),
  },

  /**
   * Emit .next/standalone — a self-contained server bundling only the modules
   * actually imported, so the runtime image needs no node_modules install.
   *
   * Required by the Dockerfile. Note that standalone does NOT copy public/ or
   * .next/static; the Dockerfile copies both explicitly. Getting that wrong is
   * silent: the app boots, /map renders its shell, and every fixture fetch 404s.
   */
  output: "standalone",

  /**
   * Cache-Control for the admin API: never stored anywhere, because it is only
   * reachable with a session cookie.
   *
   * Only the admin rule lives here. A header set in this config is written to
   * the response before the route handler's own headers, and Next then keeps it
   * (send-response.js appends a handler header only when none is present), so a
   * blanket public rule here would override every route's own policy: the
   * fixture routes' `no-store`, the five-minute search and criteria lifetimes,
   * and it would also make 400 and 500 answers publicly cacheable for an hour.
   * The public read routes therefore set their own Cache-Control on success.
   *
   * vercel.json still carries both rules for the Vercel deployment.
   */
  async headers() {
    return [
      {
        source: "/api/admin/:path*",
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      },
    ];
  },
};

export default nextConfig;
