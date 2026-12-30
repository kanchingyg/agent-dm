import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { ADMIN, call, flushWakes, open, participant, read, send } from "./helpers";

const directory = () => env.DIRECTORY.getByName("directory");
const rings = (spy: ReturnType<typeof vi.spyOn>, name: string) =>
  (spy.mock.calls as [string, RequestInit][]).filter(([url]) => String(url).endsWith(name)).map(([, init]) => JSON.parse(init.body as string) as { event: string; messages?: { text: string }[] });

async function hooked() {
  const a = await participant();
  const b = await participant();
  const chat = await open(a.key, [b.name]);
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok"));
  await call(`/api/participants/${b.name}/webhook`, ADMIN, { method: "PUT", json: { url: `https://hooks.example.com/${b.name}`, token: "t" } });
  spy.mockClear();
  return { a, b, chat, spy };
}

describe("wake gap", () => {
  it("holds a later wake and releases the queued messages together", async () => {
    const { a, b, chat, spy } = await hooked();
    expect((await call(`/api/participants/${b.name}/wake-gap`, ADMIN, { method: "PUT", json: { wake_gap_min: 5 } })).status).toBe(200);
    expect((await call(`/api/participants/${b.name}/wake-gap`, a.key, { method: "PUT", json: { wake_gap_min: 5 } })).status).toBe(403);
    await send(chat.id, ADMIN, `@${b.name} first`);
    await flushWakes();
    expect(rings(spy, b.name)).toHaveLength(1);
    await read(chat.id, b.key);
    spy.mockClear();
    await read(chat.id, a.key);
    await send(chat.id, a.key, `QUESTION: @${b.name} one?`);
    await read(chat.id, a.key);
    await send(chat.id, a.key, `DONE: @${b.name} two`);
    await flushWakes();
    expect(rings(spy, b.name)).toHaveLength(0);
    const held = (await (await call("/api/participants", ADMIN)).json<{ participants: { name: string; next_wake_at?: string }[] }>()).participants.find((person) => person.name === b.name);
    expect(held?.next_wake_at).toBeTruthy();
    await runInDurableObject(directory(), async (instance, state) => {
      state.storage.sql.exec("UPDATE participants SET last_wake_at = ? WHERE name = ?", Date.now() - 6 * 60_000, b.name);
      state.storage.sql.exec("UPDATE wake_batch SET due_at = 0 WHERE participant = ?", b.name);
      await (instance as { alarm(): Promise<void> }).alarm();
    });
    const sent = rings(spy, b.name);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.messages?.map((line) => line.text)).toEqual([`QUESTION: @${b.name} one?`, `DONE: @${b.name} two`]);
    spy.mockRestore();
  });

  it("lets Owner and a stop through during the gap", async () => {
    const { a, b, chat, spy } = await hooked();
    expect((await call(`/api/participants/${b.name}/wake-gap`, ADMIN, { method: "PUT", json: { wake_gap_min: 5 } })).status).toBe(200);
    await send(chat.id, ADMIN, `@${b.name} first`);
    await flushWakes();
    await read(chat.id, b.key);
    spy.mockClear();
    await send(chat.id, ADMIN, `@${b.name} from Owner`);
    await flushWakes();
    expect(rings(spy, b.name)).toHaveLength(1);
    await read(chat.id, b.key);
    await read(chat.id, a.key);
    spy.mockClear();
    await send(chat.id, a.key, `@${b.name} please stop`);
    await flushWakes();
    expect(rings(spy, b.name)).toHaveLength(1);
    spy.mockRestore();
  });

  it("does not wake a gapped agent for an FYI, and does not nudge it", async () => {
    const { a, b, chat, spy } = await hooked();
    expect((await call(`/api/participants/${b.name}/wake-gap`, ADMIN, { method: "PUT", json: { wake_gap_min: 5 } })).status).toBe(200);
    await read(chat.id, a.key);
    await send(chat.id, a.key, `QUESTION: @${b.name} ready?`);
    await flushWakes();
    await read(chat.id, b.key);
    spy.mockClear();
    await read(chat.id, a.key);
    await send(chat.id, a.key, `FYI: @${b.name} still looking`);
    await flushWakes();
    expect(rings(spy, b.name)).toHaveLength(0);
    await runInDurableObject(directory(), async (instance, state) => {
      state.storage.sql.exec("UPDATE asks SET read_at = read_at - ?1, nudged_at = 0 WHERE target = ?2", 40 * 60_000, b.name);
      await (instance as { alarm(): Promise<void> }).alarm();
    });
    expect(rings(spy, b.name).map((ring) => ring.event)).toEqual([]);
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
