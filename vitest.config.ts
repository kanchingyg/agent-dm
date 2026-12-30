import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The first request in each file starts the Worker, which alone takes about 5 seconds.
  // Files share one Worker instead of starting one each, which halves the run; setup.ts clears what they leave behind.
  // cli/ has its own tests, run by Bun.
  test: { include: ["test/**/*.test.ts"], testTimeout: 20_000, isolate: false, setupFiles: ["./test/setup.ts"] },
  plugins: [
    cloudflareTest({
      remoteBindings: false, // tests never call the real model
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: { ADMIN_KEY: "test-admin-key", GROQ_API_KEY: "test-groq-key" } },
    }),
  ],
});
