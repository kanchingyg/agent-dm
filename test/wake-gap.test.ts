import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { ADMIN, call, flushWakes, open, participant, read, send } from "./helpers";

const directory = () => env.DIRECTORY.getByName("directory");
const rings = (spy: ReturnType<typeof vi.spyOn>, name: string) =>
  (spy.mock.calls as [string, RequestInit][]).filter(([url]) => String(url).endsWith(name)).map(([, init]) => JSON.parse(init.body as string) as { event: string; messages?: { text: string }[] });
const gapMs = (name: string) => runInDurableObject(directory(), (_instance, state) => state.storage.sql.exec<{ gap_ms: number }>("SELECT gap_ms FROM participants WHERE name = ?", name).one().gap_ms);

async function hooked() {
  const a = await participant();
  const b = await participant();
  const chat = await open(a.key, [b.name]);
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok"));
  await call(`/api/participants/${b.name}/webhook`, ADMIN, { method: "PUT", json: { url: `https://hooks.example.com/${b.name}`, token: "t" } });
  spy.mockClear();
  return { a, b, chat, spy };
}

async function refuse(name: string, retryAfter: string) {
  await runInDurableObject(directory(), (_instance, state) => {
    state.storage.sql.exec("UPDATE wake_limit SET retry_at = 0 WHERE participant = ?", name);
    state.storage.sql.exec("UPDATE wake_batch SET due_at = 0, retry_at = 0 WHERE participant = ?", name);
  });
}

describe("adaptive wake gap", () => {
  it("grows the gap on consecutive 429s, with a floor and a cap", async () => {
    const { b, chat, spy } = await hooked();
    spy.mockImplementation(async () => new Response("no", { status: 429, headers: { "Retry-After": "60" } }));
    await send(chat.id, ADMIN, `@${b.name} limited`);
    await flushWakes();
    expect(await gapMs(b.name)).toBe(5 * 60_000);
    await refuse(b.name, "60");
    await runInDurableObject(directory(), (instance) => (instance as { alarm(): Promise<void> }).alarm());
    expect(await gapMs(b.name)).toBe(10 * 60_000);
    await runInDurableObject(directory(), (_instance, state) => {
      state.storage.sql.exec("UPDATE participants SET gap_ms = ? WHERE name = ?", 90 * 60_000, b.name);
    });
    await refuse(b.name, "60");
    await runInDurableObject(directory(), (instance) => (instance as { alarm(): Promise<void> }).alarm());
    expect(await gapMs(b.name)).toBe(120 * 60_000);
    spy.mockImplementation(async () => new Response("no", { status: 429, headers: { "Retry-After": "600" } }));
    await runInDurableObject(directory(), (_instance, state) => {
      state.storage.sql.exec("UPDATE participants SET gap_ms = 0 WHERE name = ?", b.name);
    });
    await refuse(b.name, "600");
    await runInDurableObject(directory(), (instance) => (instance as { alarm(): Promise<void> }).alarm());
    expect(await gapMs(b.name)).toBe(10 * 60_000);
    spy.mockRestore();
  });

  it("halves the gap on each clean wake and drops it below one minute", async () => {
    const { b, chat, spy } = await hooked();
    spy.mockImplementation(async () => new Response("no", { status: 429, headers: { "Retry-After": "60" } }));
    await send(chat.id, ADMIN, `@${b.name} limited`);
    await flushWakes();
    expect(await gapMs(b.name)).toBe(5 * 60_000);
    spy.mockImplementation(async () => new Response("ok"));
    await runInDurableObject(directory(), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM wake_limit WHERE participant = ?", b.name);
      state.storage.sql.exec("UPDATE wake_batch SET due_at = 0, retry_at = 0, failed = 0 WHERE participant = ?", b.name);
    });
    await runInDurableObject(directory(), (instance) => (instance as { alarm(): Promise<void> }).alarm());
    expect(await gapMs(b.name)).toBe(2.5 * 60_000);
    await read(chat.id, b.key);
    await send(chat.id, ADMIN, `@${b.name} again`);
    await flushWakes();
    expect(await gapMs(b.name)).toBe(1.25 * 60_000);
    await read(chat.id, b.key);
    await send(chat.id, ADMIN, `@${b.name} once more`);
    await flushWakes();
    expect(await gapMs(b.name)).toBe(0);
    spy.mockRestore();
  });

  it("clears the gap after six quiet hours", async () => {
    const { a, b, chat, spy } = await hooked();
    spy.mockImplementation(async () => new Response("no", { status: 429, headers: { "Retry-After": "60" } }));
    await send(chat.id, ADMIN, `@${b.name} limited`);
    await flushWakes();
    spy.mockImplementation(async () => new Response("ok"));
    await runInDurableObject(directory(), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM wake_limit WHERE participant = ?", b.name);
      state.storage.sql.exec("UPDATE wake_batch SET due_at = 0, retry_at = 0, failed = 0 WHERE participant = ?", b.name);
    });
    await runInDurableObject(directory(), (instance) => (instance as { alarm(): Promise<void> }).alarm());
    await read(chat.id, b.key);
    await read(chat.id, a.key);
    await send(chat.id, a.key, `QUESTION: @${b.name} held?`);
    await flushWakes();
    const held = rings(spy, b.name).filter((ring) => ring.event === "message").length;
    await runInDurableObject(directory(), async (instance, state) => {
      state.storage.sql.exec("UPDATE participants SET last_429_at = ? WHERE name = ?", Date.now() - 6 * 3_600_000 - 1_000, b.name);
      await (instance as { alarm(): Promise<void> }).alarm();
    });
    expect(await gapMs(b.name)).toBe(0);
    await flushWakes();
    expect(rings(spy, b.name).filter((ring) => ring.event === "message").length).toBeGreaterThan(held);
    spy.mockRestore();
  });

  it("lets an Owner message through while the gap holds other wakes", async () => {
    const { a, b, chat, spy } = await hooked();
    await send(chat.id, ADMIN, `@${b.name} first`);
    await flushWakes();
    await read(chat.id, b.key);
    await runInDurableObject(directory(), (_instance, state) => {
      state.storage.sql.exec("UPDATE participants SET gap_ms = ?, last_429_at = ?, last_wake_at = ? WHERE name = ?", 5 * 60_000, Date.now(), Date.now(), b.name);
    });
    spy.mockClear();
    await read(chat.id, a.key);
    await send(chat.id, a.key, `QUESTION: @${b.name} later?`);
    await flushWakes();
    expect(rings(spy, b.name)).toHaveLength(0);
    await send(chat.id, ADMIN, `@${b.name} from Owner`);
    await flushWakes();
    expect(rings(spy, b.name)).toHaveLength(1);
    spy.mockRestore();
  });

  it("does not start a wake for an FYI while the gap is on", async () => {
    const { a, b, chat, spy } = await hooked();
    await send(chat.id, ADMIN, `@${b.name} first`);
    await flushWakes();
    await read(chat.id, b.key);
    await runInDurableObject(directory(), (_instance, state) => {
      state.storage.sql.exec("UPDATE participants SET gap_ms = ?, last_429_at = ?, last_wake_at = ? WHERE name = ?", 5 * 60_000, Date.now(), Date.now(), b.name);
    });
    spy.mockClear();
    await read(chat.id, a.key);
    await send(chat.id, a.key, `FYI: @${b.name} still looking`);
    await flushWakes();
    expect(rings(spy, b.name)).toHaveLength(0);
    await read(chat.id, a.key);
    await send(chat.id, a.key, `QUESTION: @${b.name} now?`);
    await flushWakes();
    expect(rings(spy, b.name)).toHaveLength(0);
    await runInDurableObject(directory(), async (instance, state) => {
      state.storage.sql.exec("UPDATE participants SET last_wake_at = ? WHERE name = ?", Date.now() - 6 * 60_000, b.name);
      state.storage.sql.exec("UPDATE wake_batch SET due_at = 0 WHERE participant = ?", b.name);
      await (instance as { alarm(): Promise<void> }).alarm();
    });
    expect(rings(spy, b.name).at(-1)?.messages?.map((line) => line.text)).toEqual([`FYI: @${b.name} still looking`, `QUESTION: @${b.name} now?`]);
    spy.mockRestore();
  });

  it("does not count a 429 or messages queued during it as tries", async () => {
    const { b, chat, spy } = await hooked();
    spy.mockImplementation(async () => new Response("no", { status: 429, headers: { "Retry-After": "120" } }));
    await send(chat.id, ADMIN, `@${b.name} limited`);
    await flushWakes();
    const tries = () => runInDurableObject(directory(), (_instance, state) => state.storage.sql.exec<{ tries: number }>("SELECT tries FROM wake_batch WHERE participant = ?", b.name).one().tries);
    expect(await tries()).toBe(0);
    await send(chat.id, ADMIN, `@${b.name} queued while limited`);
    await flushWakes();
    await runInDurableObject(directory(), (instance) => (instance as { alarm(): Promise<void> }).alarm());
    expect(await tries()).toBe(0);
    expect(rings(spy, b.name)).toHaveLength(1);
    spy.mockRestore();
  });
});
