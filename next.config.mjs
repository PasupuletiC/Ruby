/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // runs instrumentation.ts at start-up: the scheduler (reminders, timers, alerts) and Telegram
    instrumentationHook: true,
    // the MCP client starts other programs; keep it out of the bundler
    serverComponentsExternalPackages: ["@modelcontextprotocol/sdk"],
  },
};

export default nextConfig;
