import path from "node:path";
import { fileURLToPath } from "node:url";

/** @type {import('next').NextConfig} */
const nextConfig = {
  outputFileTracingRoot: path.dirname(fileURLToPath(import.meta.url)),
  // Instrumentation is stable in Next 15. MCP starts programs; keep it external.
  serverExternalPackages: ["@modelcontextprotocol/sdk"],
};

export default nextConfig;
