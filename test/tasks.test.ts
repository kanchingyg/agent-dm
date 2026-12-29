import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN, call, code, flushWakes, open, participant, read, send } from "./helpers";

type Step = { n: number; status: string; result?: string; session_url?: string };
type Task = { id: number; message_id: number; status: string; steps: Step[] };
const SESSION = "https://claude.ai/code/session_1";

describe("tasks and leaders", () => {
  let lead: { name: string; key: string };
  let other: { name: string; key: string };
  let chat: { id: string };
  let spy: ReturnType<typeof vi.spyOn>;
  let up = true;

  const hook = (p: { name: string }) => call(`/api/participants/${p.name}/webhook`, ADMIN, { method: "PUT", json: { url: `https://hooks.example.com/${p.name}`, token: "t" } });
  const wakes = (name: string) => (spy.mock.calls as [string, RequestInit][]).filter(([url]) => String(url).endsWith(name)).map(([, init]) => JSON.parse(String(init.body)) as { text: string });
  const post = (path: string, key: string, json: object, method = "POST") => call(`/api/chats/${chat.id}${path}`, key, { method, json });
  const plan = (extra: object = {}) => ({ understood: "You want X", goal: "Ship X", done_when: "X is live", steps: [{ title: "Build", done_when: "tests pass", who: lead.name }, { title: "Check", done_when: "reviewed", who: other.name }], ...extra });
  const propose = async (extra?: object) => (await (await post("/tasks", lead.key, plan(extra))).json<{ task: Task }>()).task;
  const yes = (id: number) => post(`/messages/${id}/approval`, ADMIN, { yes: true }, "PUT");
  const tasks = async () => ((await read(chat.id, ADMIN)) as unknown as { tasks: Task[] }).tasks;
  const later = () => runInDurableObject(env.DIRECTORY.getByName("directory"), (_, state) => void state.storage.sql.exec("UPDATE steps SET ring_at = 1 WHERE status = 'doing'"));

  beforeEach(async () => {
    up = true;
    spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => (up ? Response.json({ claude_code_session_url: SESSION }) : new Response("no", { status: 500 })));
    lead = await participant();
    other = await participant();
    chat = await open(ADMIN, [lead.name, other.name]);
    await hook(lead);
    await hook(other);
    await flushWakes();
    spy.mockClear();
  });
  afterEach(() => spy.mockRestore());

  it("start nothing before Yes, then run each step in its own wake with the last result", async () => {
    const task = await propose();
    await flushWakes();
    expect(task.status).toBe("proposed");
    expect(wakes(lead.name)).toEqual([]);

    expect((await yes(task.message_id)).status).toBe(200);
    await flushWakes();
    expect(wakes(lead.name)).toHaveLength(1);
    expect(wakes(lead.name)[0]!.text).toContain("step 1 of 2 [doing]");
    expect(wakes(other.name)).toEqual([]);
    expect((await tasks())[0]!.steps[0]).toMatchObject({ status: "doing", session_url: SESSION });

    expect((await post(`/tasks/${task.id}/steps/1`, other.key, { result: "x" })).status).toBe(409);
    expect((await post(`/tasks/${task.id}/steps/1`, lead.key, { result: "commit abc123" })).status).toBe(200);
    expect((await post(`/tasks/${task.id}/steps/1`, lead.key, { result: "again" })).status).toBe(409);
    await flushWakes();
    expect(wakes(other.name)).toHaveLength(1);
    expect(wakes(other.name)[0]!.text).toContain("commit abc123");

    expect((await post(`/tasks/${task.id}/steps/2`, other.key, { result: "fine" })).status).toBe(200);
    expect((await tasks())[0]!.status).toBe("done");
    expect((await read(chat.id, ADMIN)).messages.at(-1)!.text).toContain("DONE: Ship X");
  });

  it("close an older open plan, stop on No, and start only the copy Owner asked for again", async () => {
    const first = await propose();
    const second = await propose({ goal: "Ship Y" });
    expect((await yes(first.message_id)).status).toBe(409);
    await post(`/messages/${second.message_id}/approval`, ADMIN, { yes: false }, "PUT");
    expect((await tasks()).map((t) => t.status)).toEqual(["stopped", "stopped"]);
    const { message } = await (await post(`/messages/${second.message_id}/approval/resend`, ADMIN, {})).json<{ message: { id: number } }>();
    expect((await tasks())[0]).toMatchObject({ message_id: message.id, goal: "Ship Y", status: "proposed" });
    expect((await yes(message.id)).status).toBe(200);
    expect((await tasks()).map((t) => t.status)).toEqual(["active", "stopped", "stopped"]);
  });

  it("bring back a plan its agent stopped before any answer", async () => {
    const task = await propose();
    await post(`/tasks/${task.id}`, ADMIN, { action: "stop" });
    expect((await post(`/messages/${task.message_id}/approval/resend`, ADMIN, {})).status).toBe(201);
    expect((await tasks()).map((t) => t.status)).toEqual(["proposed", "stopped"]);
  });

  it("resume at the step that crashed, and call it stalled in the end", async () => {
    const task = await propose();
    await yes(task.message_id);
    await flushWakes();
    await post(`/tasks/${task.id}/steps/1`, lead.key, { result: "commit abc123" });
    for (let i = 0; i < 4; i++) {
      await later();
      await flushWakes();
    }
    expect(wakes(lead.name)).toHaveLength(1);
    expect(wakes(other.name)).toHaveLength(3);
    expect(wakes(other.name)[2]!.text).toContain("commit abc123");
    expect((await tasks())[0]!.steps.map((s) => s.status)).toEqual(["done", "stalled"]);
    expect((await post(`/tasks/${task.id}`, ADMIN, { action: "retry" })).status).toBe(200);
    await flushWakes();
    expect(wakes(other.name)).toHaveLength(4);
  });

  it("keep a refused step for later and do not count it as started", async () => {
    up = false;
    const task = await propose();
    await yes(task.message_id);
    await flushWakes();
    expect((await tasks())[0]!.steps[0]!.status).toBe("doing");
    up = true;
    await runInDurableObject(env.DIRECTORY.getByName("directory"), (_, state) => void state.storage.sql.exec("DELETE FROM wake_limit"));
    await later();
    await flushWakes();
    expect((await tasks())[0]!.steps[0]!.session_url).toBe(SESSION);
  });

  it("cannot start a replaced plan, and a stopped task starts no further step", async () => {
    const first = await propose();
    const second = await propose({ goal: "Ship Y", replaces: first.id });
    expect((await yes(first.message_id)).status).toBe(409);
    await yes(second.message_id);
    expect((await post(`/tasks/${second.id}`, ADMIN, { action: "stop" })).status).toBe(200);
    await flushWakes();
    expect(wakes(lead.name)).toEqual([]);
  });

  it("finish a step from a DONE: reply, for connectors without the new tools", async () => {
    const task = await propose();
    await yes(task.message_id);
    await flushWakes();
    await read(chat.id, lead.key);
    expect((await post("/messages", lead.key, { text: "DONE: commit abc123", reply_to: task.message_id })).status).toBe(201);
    expect((await tasks())[0]!.steps.map((s) => s.status)).toEqual(["done", "doing"]);
  });

  it("wake only the leader Owner confirmed, unless Owner names someone", async () => {
    const card = await (await post("/leader", lead.key, { name: lead.name, why: "Knows the repo" })).json<{ message: { id: number } }>();
    expect(await code(await post("/leader", other.key, { name: other.name, why: "Me" }))).toBe("already_proposed");
    await yes(card.message.id);
    await flushWakes();
    spy.mockClear();
    await send(chat.id, ADMIN, "Where are we?");
    await flushWakes();
    expect([wakes(lead.name).length, wakes(other.name).length]).toEqual([1, 0]);
    await send(chat.id, ADMIN, `@${other.name} and you?`);
    await flushWakes();
    expect(wakes(other.name)).toHaveLength(1);
  });

  it("hold a second answer from a twin session once", async () => {
    await send(chat.id, ADMIN, "Status?");
    await read(chat.id, lead.key);
    const answer = (text: string) => post("/messages", lead.key, { text, reply_to: 1 });
    expect((await answer("ANSWER: all good")).status).toBe(201);
    expect(await code(await answer("ANSWER: everything is fine"))).toBe("already_answered");
    expect((await answer("ANSWER: one more thing")).status).toBe(201);
  });

  it("read one room's inbox and leave the others unread", async () => {
    const second = await open(ADMIN, [lead.name]);
    await send(chat.id, ADMIN, "one");
    await send(second.id, ADMIN, "two");
    type Inbox = { chats: { messages: { text: string }[] }[] };
    const inbox = async (query = "") => (await (await call(`/api/inbox${query}`, lead.key)).json<Inbox>()).chats.flatMap((c) => c.messages.map((m) => m.text));
    expect(await inbox(`?chat_id=${chat.id}`)).toEqual(["one"]);
    expect(await inbox()).toEqual(["two"]);
  });

  it("log which tool ran, never what was said", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await call("/mcp", lead.key, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { chat_id: chat.id, text: "FYI: secret-words" } } },
    }).then((r) => r.text());
    const lines = log.mock.calls.map(([line]) => String(line));
    log.mockRestore();
    expect(lines.find((l) => l.includes('"event":"tool"'))).toContain('"tool":"send_message"');
    expect(lines.join()).not.toContain("secret-words");
  });
});
