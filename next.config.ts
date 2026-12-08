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
   * Cache-Control for the API surface.
   *
   * These rules used to live in vercel.json, which stops being read the moment
   * the app is served by anything other than Vercel. They are real behaviour,
   * not platform decoration — the public read routes are static fixture data
   * that should sit in a CDN or browser cache, and the admin routes must never
   * be stored anywhere, because they are only reachable with a session cookie.
   *
   * The negative lookahead is what keeps the two apart: /api/admin/* must not
   * pick up the public rule, and Next applies every matching rule rather than
   * only the first, so excluding it in the pattern is the only way.
   */
  async headers() {
    return [
      {
        source: "/api/:path((?!admin).*)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=3600, stale-while-revalidate=86400",
          },
        ],
      },
      {
        source: "/api/admin/:path*",
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      },
    ];
  },
};

export default nextConfig;
