import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The first request in each file starts the Worker, which alone takes about 5 seconds.
  test: { testTimeout: 20_000 },
  plugins: [
    cloudflareTest({
      remoteBindings: false, // tests never call the real model
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: { ADMIN_KEY: "test-admin-key", GROQ_API_KEY: "test-groq-key" } },
    }),
  ],
});
