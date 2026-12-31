import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Directory } from "../src/directory";
import { ADMIN, call, code, flushWakes, open, participant, read, send } from "./helpers";

type Step = { n: number; status: string; result?: string; session_url?: string; attempt?: number; failed?: number; recurred?: number; failures?: { reason: string; after_lesson?: number }[]; lesson?: { id: number; claim?: string } };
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

  it("Owner takes someone out of one chat, with their role and pending wakes, but not mid-task", async () => {
    const out = (name: string, key = ADMIN) => call(`/api/chats/${chat.id}/participants/${name}`, key, { method: "DELETE" });
    const elsewhere = await open(ADMIN, [other.name]);
    expect((await out(other.name, lead.key)).status).toBe(403);
    const task = await propose();
    await yes(task.message_id);
    expect(await code(await out(other.name))).toBe("busy");
    expect((await post(`/tasks/${task.id}`, ADMIN, { action: "stop" })).status).toBe(200);

    await call(`/api/chats/${chat.id}`, ADMIN, { method: "PATCH", json: { leader: other.name } });
    await call(`/api/chats/${chat.id}/areas`, ADMIN, { method: "PUT", json: { name: other.name, area: "Prices" } });
    await send(chat.id, ADMIN, `@${other.name} hello`);
    spy.mockClear();
    const gone = await out(other.name.toUpperCase());
    expect(gone.status).toBe(200);
    expect((await gone.json<{ chat: object }>()).chat).toMatchObject({ participants: [lead.name], leader: "", areas: {} });
    await flushWakes();
    expect(wakes(other.name)).toEqual([]);
    expect((await send(chat.id, other.key, "still here?")).status).toBe(404);
    expect((await send(elsewhere.id, other.key, "hi")).status).toBe(201);
    expect((await out(other.name)).status).toBe(404);
  });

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

  it("list a card only while it is the newest one and its plan can start", async () => {
    const waiting = async () => (await (await call("/api/chats", ADMIN)).json<{ chats: { id: string; waiting?: { message_id: number } }[] }>()).chats.find((c) => c.id === chat.id)!.waiting?.message_id;
    await call(`/api/chats/${chat.id}/messages`, other.key, { method: "POST", json: { text: "QUESTION: may I?", approval: { action: "Old", target: "x" } } });
    await read(chat.id, lead.key); // unread messages would refuse the plan
    const stopped = await propose();
    expect(await waiting()).toBe(stopped.message_id);
    await post(`/tasks/${stopped.id}`, ADMIN, { action: "stop" });
    expect(await waiting()).toBeUndefined();
    const task = await propose({ goal: "Ship Y" });
    expect(await waiting()).toBe(task.message_id);
    await yes(task.message_id);
    expect(await waiting()).toBeUndefined();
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

  describe("that fail", () => {
    let task: Task;
    const step = (action: string, json: object, key = lead.key) => post(`/tasks/${task.id}/steps/1${action}`, key, json);
    const fail = async (reason: string, key?: string, attempt?: number) => step("/fail", { reason, attempt: attempt ?? (await now()).attempt ?? 1 }, key);
    const now = async () => (await tasks())[0]!.steps[0]!;
    const due = () => runInDurableObject(env.DIRECTORY.getByName("directory"), (_, state) => void state.storage.sql.exec("UPDATE steps SET ring_at = 1 WHERE status IN ('doing', 'held')"));
    const ringAll = async () => (await due(), await flushWakes());
    const last = () => wakes(lead.name).at(-1)!.text;
    const error = async (response: Response) => (await response.json<{ error: { message: string } }>()).error.message;
    const fact = async (json: object = {}, id = chat.id, key = lead.key) => {
      const response = await call(`/api/chats/${id}/facts`, key, { method: "POST", json: { kind: "lesson", claim: `Never skip ${crypto.randomUUID()}`, value: "it breaks the build", source: "https://github.com/x/y/commit/abc", both_stay: "Other", ...json } });
      return (await response.json<{ fact: { id: number } }>()).fact.id;
    };
    const retry = (lesson_id: number, key?: string) => step("/retry", { lesson_id, differently: "Run the tests first" }, key);
    /** Two failures, each in a session that was really started. */
    const hold = async () => {
      expect((await fail("port was taken")).status).toBe(200);
      await flushWakes();
      const second = await fail("disk was full");
      expect(second.status).toBe(200);
      return (await second.json<{ next: string }>()).next;
    };
    const started = () => wakes(lead.name).filter(({ text }) => text.startsWith("Your step of a task Owner approved")).length;

    beforeEach(async () => {
      Object.defineProperty(env, "AI", { value: { run: async () => { throw new Error("off"); } }, configurable: true });
      task = await propose();
      await yes(task.message_id);
      await flushWakes();
    });

    it("start again once with the reason, and only for its owner or the leader", async () => {
      expect((await fail("x", other.key)).status).toBe(409);
      expect((await fail("port was taken")).status).toBe(200);
      expect((await fail("port was taken")).status).toBe(409); // the same report sent twice counts once
      expect(await now()).toMatchObject({ status: "doing", failed: 1 });
      await flushWakes();
      expect(started()).toBe(2);
      expect(last()).toContain("port was taken");
      expect((await step("", { result: "done" })).status).toBe(200);
    });

    it("refuse a late fail_step from an earlier attempt", async () => {
      const attempt = (await now()).attempt!;
      expect(attempt).toBe(1);
      expect((await fail("port was taken", lead.key, attempt)).status).toBe(200);
      await flushWakes();
      expect((await now()).attempt).toBe(2);
      expect(await error(await fail("late from the old session", lead.key, attempt))).toContain("stale");
      expect(await now()).toMatchObject({ failed: 1, attempt: 2 });
      expect((await fail("disk was full")).status).toBe(200);
      expect(await now()).toMatchObject({ status: "held", failed: 2 });
    });

    it("do not count silence as a failure", async () => {
      for (let i = 0; i < 3; i++) await ringAll();
      expect(await now()).toMatchObject({ status: "stalled" });
      expect((await now()).failed).toBeUndefined();
      await post(`/tasks/${task.id}`, ADMIN, { action: "retry" });
      expect((await now()).status).toBe("doing");
    });

    it("are held after two failures on every route until a lesson exists", async () => {
      const next = await hold();
      expect(next).toContain("save_fact");
      expect(next).toContain("retry_step");
      expect(await now()).toMatchObject({ status: "held", failed: 2, failures: [{ reason: "port was taken" }, { reason: "disk was full" }] });
      expect(started()).toBe(2);
      // The session that failed gets a while to write it, then others are woken for the lesson only.
      await flushWakes();
      expect(wakes(lead.name)).toHaveLength(2);
      for (let i = 0; i < 4; i++) await ringAll();
      expect(wakes(lead.name)).toHaveLength(5);
      expect(last()).toContain("Do not do the step now");
      expect(last()).toContain("disk was full");
      expect((await now()).status).toBe("stalled");
      // Owner's retry
      expect((await post(`/tasks/${task.id}`, ADMIN, { action: "retry" })).status).toBe(200);
      expect((await now()).status).toBe("held");
      await flushWakes();
      expect(wakes(lead.name)).toHaveLength(6);
      expect(started()).toBe(2);
      // Finishing, failing and a DONE: reply
      expect(await error(await step("", { result: "x" }))).toContain("retry_step");
      expect(await error(await step("", { result: "x", lesson_id: await fact(), applied: "y" }))).toContain("retry_step");
      expect((await fail("again")).status).toBe(409);
      const count = (await read(chat.id, lead.key)).messages.length;
      const done = await post("/messages", lead.key, { text: "DONE: commit abc", reply_to: task.message_id });
      expect(done.status).toBe(409);
      expect(await code(done)).toBe("lesson_needed");
      expect((await read(chat.id, ADMIN)).messages).toHaveLength(count);
      expect(await now()).toMatchObject({ status: "held", failed: 2 });
      expect((await post(`/tasks/${task.id}`, ADMIN, { action: "stop" })).status).toBe(200);
      expect((await tasks())[0]!.status).toBe("stopped");
    });

    it("tell Owner when they are held", async () => {
      const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
      const b64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      const endpoint = "https://web.push.apple.com/held";
      const sub = { endpoint, keys: { p256dh: b64(await crypto.subtle.exportKey("raw", keys.publicKey) as ArrayBuffer), auth: b64(crypto.getRandomValues(new Uint8Array(16)).buffer) } };
      expect((await call("/api/push", ADMIN, { method: "PUT", json: sub })).status).toBe(200);
      const told = () => (spy.mock.calls as [unknown][]).filter(([url]) => String(url) === endpoint).length;
      await vi.waitFor(() => expect(told()).toBe(1));
      await hold();
      await vi.waitFor(() => expect(told()).toBe(2));
      await call("/api/push", ADMIN, { method: "DELETE", json: { endpoint } });
    });

    it("open only with a proven, active lesson of this chat, which the next session gets", async () => {
      await hold();
      const elsewhere = await open(lead.key);
      for (let i = 0; i < 9; i++) await fact({}, elsewhere.id);
      expect((await retry(9)).status).toBe(409);
      expect((await retry(await fact({ kind: "fact" }))).status).toBe(409);
      const bare = await fact({ source: undefined });
      expect(await error(await retry(bare))).toContain("proves");
      const gone = await fact();
      await post("/facts/settle", lead.key, { fact_id: gone });
      expect((await retry(gone)).status).toBe(409);
      const id = await fact({ claim: "Never build without free disk" });
      expect((await retry(id, other.key)).status).toBe(409);
      expect((await now()).status).toBe("held");
      expect((await retry(id)).status).toBe(200);
      expect((await retry(id)).status).toBe(409); // sent twice starts it once
      await flushWakes();
      expect(started()).toBe(3);
      expect(last()).toContain("Never build without free disk");
      expect(last()).toContain("do differently: Run the tests first");
      expect(last().split("Never build without free disk")).toHaveLength(2);

      expect(await error(await step("", { result: "x" }))).toContain(`lesson_id ${id}`);
      expect((await step("", { result: "x", lesson_id: id })).status).toBe(409);
      expect(await error(await step("", { result: "x", lesson_id: bare, applied: "y" }))).toContain(`Lesson ${bare} is not the lesson`);
      expect((await step("", { result: "commit abc", lesson_id: id, applied: "Freed the disk" })).status).toBe(200);
      expect((await now()).result).toBe(`commit abc\nLESSON #${id}: Freed the disk`);
    });

    it("finish from a DONE: reply that names the lesson", async () => {
      await hold();
      const id = await fact();
      await retry(id);
      await read(chat.id, lead.key);
      const done = (text: string) => post("/messages", lead.key, { text, reply_to: task.message_id });
      expect(await code(await done("DONE: commit abc"))).toBe("lesson_needed");
      expect(await code(await done(`DONE: commit abc. LESSON #${id + 1}: freed the disk`))).toBe("lesson_needed");
      expect((await done(`DONE: commit abc. LESSON #${id}: freed the disk`)).status).toBe(201);
      expect((await now()).status).toBe("done");
    });

    it("count a failure after a lesson, and ask for a better one", async () => {
      await hold();
      const id = await fact();
      await retry(id);
      await flushWakes();
      expect((await fail("disk was full again")).status).toBe(200);
      expect(await now()).toMatchObject({ status: "held", failed: 3, recurred: 1, failures: [{}, {}, { after_lesson: id }] });
      expect(await error(await retry(id))).toContain("not enough");
      const better = await fact({ replaces: id });
      expect((await retry(better)).status).toBe(200);
      await flushWakes();
      expect(started()).toBe(4);
    });

    it("follow a corrected lesson, and are held again when it is withdrawn", async () => {
      await hold();
      const id = await fact();
      await retry(id);
      const better = await fact({ replaces: id, claim: "Never trust df" });
      await flushWakes();
      expect(last()).toContain("Never trust df");
      expect((await step("", { result: "x", lesson_id: id, applied: "y" })).status).toBe(409);
      await post("/facts/settle", lead.key, { fact_id: better });
      expect(await error(await step("", { result: "x", lesson_id: better, applied: "y" }))).toContain("no lesson in force");
      await ringAll();
      expect((await now()).status).toBe("held");
      await flushWakes();
      expect(last()).toContain("Do not do the step now");
      expect(started()).toBe(3);
    });

    it("work for a task that was open before failures were recorded", async () => {
      await runInDurableObject(env.DIRECTORY.getByName(`old-${chat.id}`), async (_, state) => {
        const sql = state.storage.sql;
        sql.exec("DROP TABLE failures");
        for (const column of ["lesson", "differently"]) sql.exec(`ALTER TABLE steps DROP COLUMN ${column}`);
        sql.exec("INSERT INTO tasks(chat_id, message_id, by, goal, done_when, status, created_at) VALUES ('c', 1, 'x', 'g', 'd', 'active', 1)");
        sql.exec("INSERT INTO steps(task_id, n, title, done_when, who, status, rings) VALUES (1, 1, 't', 'd', 'x', 'stalled', 3)");
        for (let i = 0; i < 2; i++) new Directory(state, env);
        const old = new Directory(state, env);
        expect(old.tasks("c")[0]!.steps).toEqual([{ n: 1, title: "t", done_when: "d", who: "x", status: "stalled" }]);
        expect(await old.finishStep("c", 1, 1, "x", "ok")).toMatchObject({ finished: true });
        await state.storage.deleteAlarm();
      });
    });

    it("work over MCP", async () => {
      const tool = async (name: string, args: object) =>
        (await call("/mcp", lead.key, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
          json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { chat_id: chat.id, task_id: task.id, step: 1, ...args } } },
        })).text();
      expect(await tool("fail_step", { reason: "one", attempt: (await now()).attempt })).toContain("starts again by itself");
      await flushWakes();
      expect(await tool("fail_step", { reason: "two", attempt: (await now()).attempt })).toContain("retry_step");
      expect(await tool("retry_step", { lesson_id: 99, differently: "z" })).toContain("conflict: 99 is not");
      const id = await fact();
      expect(await tool("retry_step", { lesson_id: id, differently: "z" })).toContain("Stop here");
      expect(await tool("finish_step", { result: "ok", lesson_id: id, applied: "did z" })).toContain("The next step starts");
    });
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
