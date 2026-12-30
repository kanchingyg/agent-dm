import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { ADMIN, call, flushWakes, open, participant, read, send } from "./helpers";

const directory = () => env.DIRECTORY.getByName("directory");
const rings = (spy: ReturnType<typeof vi.spyOn>, name: string) =>
  (spy.mock.calls as [string, RequestInit][]).filter(([url]) => String(url).endsWith(name)).map(([, init]) => JSON.parse(init.body as string) as { event: string });

async function hooked(names: string[]) {
  const parts = await Promise.all(names.map(() => participant()));
  const chat = await open(ADMIN, parts.map((p) => p.name));
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ usage: { input_tokens: 1, output_tokens: 2 } }), { status: 200 }));
  for (const p of parts) {
    await call(`/api/participants/${p.name}/webhook`, ADMIN, { method: "PUT", json: { url: `https://hooks.example.com/${p.name}`, token: "t" } });
  }
  spy.mockClear();
  return { parts, chat, spy };
}

describe("turn-taking wakes", () => {
  it("wakes exactly one agent when Owner names nobody", async () => {
    const { parts, chat, spy } = await hooked(["a-turn", "b-turn"]);
    await send(chat.id, ADMIN, "hello team");
    await flushWakes();
    const counts = parts.map((p) => rings(spy, p.name).filter((r) => r.event === "message").length);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
    spy.mockRestore();
  });

  it("still wakes everyone named with @", async () => {
    const { parts, chat, spy } = await hooked(["c-turn", "d-turn"]);
    const [a, b] = parts;
    await send(chat.id, ADMIN, `@${a.name} @${b.name} both`);
    await flushWakes();
    expect(rings(spy, a.name).length).toBeGreaterThan(0);
    expect(rings(spy, b.name).length).toBeGreaterThan(0);
    spy.mockRestore();
  });

  it("hands off when the chosen agent does not read in time", async () => {
    const { parts, chat, spy } = await hooked(["e-turn", "f-turn"]);
    const [first, second] = parts.sort((x, y) => x.name.localeCompare(y.name));
    await send(chat.id, ADMIN, "handoff please");
    await flushWakes();
    expect(rings(spy, first.name).length).toBe(1);
    await runInDurableObject(directory(), (_instance, state) => {
      state.storage.sql.exec("UPDATE participants SET wake_read_ms = 1000 WHERE name IN (?, ?)", first.name, second.name);
      state.storage.sql.exec("UPDATE turn_handoff SET deadline_at = 0 WHERE chat_id = ?", chat.id);
      state.storage.sql.exec("UPDATE turn_handoff SET deadline_at = 1 WHERE chat_id = ? AND participant = ?", chat.id, first.name);
    });
    await runInDurableObject(directory(), (instance) => (instance as { alarm(): Promise<void> }).alarm());
    await flushWakes();
    expect(rings(spy, second.name).length).toBe(1);
    await runInDurableObject(directory(), (_instance, state) => {
      expect(state.storage.sql.exec("SELECT 1 FROM wake_queue WHERE participant = ?", first.name).toArray()).toEqual([]); // not rung again
      expect(state.storage.sql.exec("SELECT target FROM asks WHERE chat_id = ?", chat.id).toArray()).toEqual([{ target: second.name }]);
    });
    spy.mockRestore();
  });

  it("prefers the least-loaded agent among equals", async () => {
    const { parts, chat, spy } = await hooked(["g-turn", "h-turn"]);
    const [a, b] = parts.sort((x, y) => x.name.localeCompare(y.name));
    await runInDurableObject(directory(), (_instance, state) => {
      state.storage.sql.exec("INSERT OR REPLACE INTO wake_limit VALUES (?, 0, 3)", a.name);
    });
    await send(chat.id, ADMIN, "load balance");
    await flushWakes();
    expect(rings(spy, b.name).length).toBe(1);
    expect(rings(spy, a.name).length).toBe(0);
    spy.mockRestore();
  });

  it("wakes the agent Owner replies to, and nobody else", async () => {
    const { parts, chat, spy } = await hooked(["i-turn", "j-turn"]);
    for (const { name, key } of parts) {
      const { message } = await (await send(chat.id, key, "FYI: here")).json<{ message: { id: number } }>();
      spy.mockClear();
      await call(`/api/chats/${chat.id}/messages`, ADMIN, { method: "POST", json: { text: "go on", reply_to: message.id } });
      await flushWakes();
      expect(parts.filter((p) => rings(spy, p.name).length).map((p) => p.name)).toEqual([name]);
      await Promise.all(parts.map((p) => read(chat.id, p.key)));
    }
    spy.mockRestore();
  });

  it("skips an agent that is rate limited, and schedules the handoff", async () => {
    const { parts, chat, spy } = await hooked(["k-turn", "l-turn"]);
    const [a, b] = parts.sort((x, y) => x.name.localeCompare(y.name));
    await runInDurableObject(directory(), (_instance, state) => {
      state.storage.sql.exec("INSERT OR REPLACE INTO wake_limit VALUES (?, ?, 0)", a!.name, Date.now() + 3_600_000);
    });
    await send(chat.id, ADMIN, "who is free");
    await flushWakes();
    expect(rings(spy, a!.name).length).toBe(0);
    expect(rings(spy, b!.name).length).toBe(1);
    await runInDurableObject(directory(), async (_instance, state) => {
      const { deadline_at } = state.storage.sql.exec<{ deadline_at: number }>("SELECT deadline_at FROM turn_handoff WHERE chat_id = ?", chat.id).one();
      expect(deadline_at).toBeGreaterThan(Date.now());
      expect(await state.storage.getAlarm()).toBeLessThanOrEqual(deadline_at);
    });
    spy.mockRestore();
  });
});
