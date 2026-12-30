import { afterEach, expect, it, vi } from "vitest";
import { type Caller } from "../src/actions";
import { fxInput, fxRate } from "../src/fx";

const agent: Caller = { name: "a", kind: "agent", owner: false };
afterEach(() => vi.restoreAllMocks());

it("reads a rate with the key and never returns the key", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ pyg_me: 6293.65 }));
  const out = await fxRate(agent, { path: "/v1/rates/USD" }, "fx_secret");
  expect(out).toMatchObject({ data: { pyg_me: 6293.65 } });
  expect(JSON.stringify(out)).not.toContain("fx_secret");
  expect(spy.mock.calls[0]![1]!.headers).toEqual({ "X-API-Key": "fx_secret" });
});

it("turns guests away and says when the key is missing", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 401 }));
  await expect(fxRate({ ...agent, seat: { role: "guest" } as Caller["seat"] }, { path: "/v1/rates" }, "k")).rejects.toMatchObject({ code: "forbidden" });
  expect(spy).not.toHaveBeenCalled();
  await expect(fxRate(agent, { path: "/v1/rates" }, undefined)).rejects.toMatchObject({ code: "fx_off" });
});

it("only reaches the read-only data paths", () => {
  for (const path of ["/v1/rates", "/v1/rates/USD/history?days=30", "/v1/convert?from=USD&to=BRL&amount=100", "/v1/official/USD?date=2026-12-29", "/v1/spread/USD", "/v1/public/street"])
    expect(fxInput.safeParse({ path }).success, path).toBe(true);
  for (const path of ["/admin/v1/keys", "/customer/v1/keys", "/v1/snapshots", "/v1/rates/../../admin", "/v1/rates/%2e%2e/x", "//evil.com/v1/rates", "https://evil.com", ".evil.com/v1/rates"])
    expect(fxInput.safeParse({ path }).success, path).toBe(false);
});
