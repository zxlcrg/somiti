import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["pg"],
  // Stop `next dev` from writing AGENTS.md and CLAUDE.md into the repo root.
  agentRules: false,
  // `pnpm dev` only: lets a phone or another PC on the same Wi-Fi open the dev server, e.g. DEV_ORIGINS=192.168.1.20
  allowedDevOrigins: process.env.DEV_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean),
  // The opening-balance sheet (up to 1 MB, and Bangla text takes three bytes a letter) is posted twice: to preview, then to import.
  experimental: { serverActions: { bodySizeLimit: "4mb" } },
};

export default withNextIntl(nextConfig);
