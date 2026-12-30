import { expect, it } from "vitest";
import { exports } from "cloudflare:workers";

it("opens the app when a share reaches the server before the service worker controls the page", async () => {
  const form = new FormData();
  form.set("text", "hello");
  const response = await exports.default.fetch(new Request("https://test.local/share", { method: "POST", body: form, redirect: "manual" }));
  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toBe("https://test.local/");
});
