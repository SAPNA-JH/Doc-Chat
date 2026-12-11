import path from "node:path";
import type { NextConfig } from "next";

// The browser only ever talks to this Next.js server. Requests to /api/* are
// proxied to the Express backend, so the session cookie stays first-party and
// the backend never needs to be exposed or configured for CORS.
const backendUrl = process.env.BACKEND_URL || "http://localhost:4000";

const nextConfig: NextConfig = {
  output: "standalone",
  // Pin the root to this folder; otherwise the repo-root package.json makes
  // Next.js treat the whole repo as the app and nests the build output.
  outputFileTracingRoot: path.join(__dirname),
  poweredByHeader: false,
  turbopack: {
    root: path.join(__dirname),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  experimental: {
    // Answers can take longer than the default 30s proxy timeout (the model
    // "thinks" before answering), so allow up to 3 minutes.
    proxyTimeout: 180_000,
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${backendUrl}/api/:path*` }];
  },
};

export default nextConfig;
