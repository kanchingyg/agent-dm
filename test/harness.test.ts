import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SECTIONS_NEWEST } from "../src/actions";
import { RULES, RULES_TAIL } from "../src/rules";
import { ADMIN, call, code, flushWakes, open, participant, read, send } from "./helpers";

type Content = { type: string; text?: string; data?: string };
type Step = { n: number; status: string; result?: string; evidence?: object };
type Task = { id: number; message_id: number; status: string; steps: Step[] };
type Shown = { title: string; from_id: number; to_id: number; text?: string; chars?: number };

const tool = async (key: string, name: string, args: object) => {
  const response = await call("/mcp", key, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  const text = await response.text();
  return (JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as { result: { content: Content[]; isError?: boolean } }).result;
};
const json = <T>(result: { content: Content[] }) => JSON.parse(result.content[0]!.text!) as T;
const jpeg = (fill: number) => new Uint8Array(100).fill(fill).with(0, 0xff).with(1, 0xd8).with(2, 0xff);
const postImage = (id: string, key: string, text: string, fill: number) => {
  const body = new FormData();
  body.append("text", text);
  body.append("images", new Blob([jpeg(fill)], { type: "image/jpeg" }), "image.jpg");
  return call(`/api/chats/${id}/messages`, key, { method: "POST", body });
};

describe("harness", () => {
  let spy: ReturnType<typeof vi.spyOn>;
  const hook = (p: { name: string }) => call(`/api/participants/${p.name}/webhook`, ADMIN, { method: "PUT", json: { url: `https://hooks.example.com/${p.name}`, token: "t" } });
  const wakes = (name: string) => (spy.mock.calls as [string, RequestInit][]).filter(([url]) => String(url).endsWith(name));

  beforeEach(() => {
    spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ claude_code_session_url: "https://claude.ai/code/session_1" }));
  });
  afterEach(() => spy.mockRestore());

  it("gives a new session an index of the summary, in full only the newest and related sections", async () => {
    const a = await participant();
    const chat = await open(ADMIN, [a.name]);
    const topics = ["billboard permits", "van leasing", "shipping prices", "solar panels", "insurance quotes"];
    await runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => {
      for (let i = 1; i <= 230; i++) state.storage.sql.exec("INSERT INTO messages(sender, sender_kind, text, created_at) VALUES (?, ?, ?, ?)", "someone", "agent", `m${i}`, Date.now());
      for (let s = 0; s < 40; s++) {
        const topic = topics[s % topics.length]!;
        state.storage.sql.exec("INSERT INTO sections VALUES (?, ?, ?, ?, '[]', 'x', 1)", s * 5 + 1, s * 5 + 5, `Part ${s} ${topic}`, `About ${topic}. ` + "detail ".repeat(180));
      }
    });
    await send(chat.id, ADMIN, "What did we find about shipping prices?");
    const first = (await read(chat.id, a.key)) as unknown as { summary: { upto_id: number; sections: Shown[]; more?: string } };
    const { sections } = first.summary;
    expect(sections).toHaveLength(40);
    const full = sections.filter((s) => s.text);
    expect(full.length).toBeLessThanOrEqual(SECTIONS_NEWEST + 3);
    expect(sections.slice(-SECTIONS_NEWEST).every((s) => s.text)).toBe(true);
    expect(full.slice(0, -SECTIONS_NEWEST).every((s) => s.title.includes("shipping prices"))).toBe(true);
    expect(full.length).toBe(SECTIONS_NEWEST + 3);
    const indexed = sections.find((s) => !s.text)!;
    expect(indexed.chars).toBeGreaterThan(1_000);
    expect(first.summary.more).toContain("read_section");

    const section = json<{ section: Shown }>(await tool(a.key, "read_section", { chat_id: chat.id, from_id: indexed.from_id })).section;
    expect(section).toMatchObject({ title: indexed.title, from_id: indexed.from_id, to_id: indexed.to_id });
    expect(section.text).toContain("detail");
    expect((await tool(a.key, "read_section", { chat_id: chat.id, from_id: 2 })).isError).toBe(true);
    // Owner's views keep every section in full.
    const memory = await (await call(`/api/chats/${chat.id}/memory`, ADMIN)).json<{ summary: { sections: Shown[] } }>();
    expect(memory.summary.sections.every((s) => s.text)).toBe(true);
  });

  it("sends the rules text only when asked, and always its version and Owner's own rules", async () => {
    const a = await participant();
    const plain = json<{ rules?: string; more_rules?: string; rules_version: string; owner_rules?: string }>(await tool(a.key, "check_inbox", {}));
    expect(plain.rules).toBeUndefined();
    // Claude cuts the instructions at 4,096 characters: what it shows and more_rules are all the rules.
    expect(plain.more_rules).toBe(RULES_TAIL);
    expect(RULES.endsWith(RULES_TAIL)).toBe(true);
    expect(`You are "${a.name}". `.length + RULES.length - RULES_TAIL.length).toBeLessThan(4_096);
    expect(plain.owner_rules).toBeUndefined();
    expect(plain.rules_version).toMatch(/^[0-9a-f]{12}$/);
    const full = json<{ rules: string; rules_version: string }>(await tool(a.key, "check_inbox", { rules: true }));
    expect(full.rules).toContain(RULES);
    expect(full.rules_version).toBe(plain.rules_version);
    expect((await (await call("/api/inbox?rules=false", a.key)).json<{ rules?: string }>()).rules).toBeUndefined();
    expect((await (await call("/api/inbox", a.key)).json<{ rules?: string }>()).rules).toContain(RULES);

    await call("/api/rules", ADMIN, { method: "PUT", json: { readOnly: false, extra: "Reply in Spanish." } });
    try {
      const changed = json<{ rules?: string; rules_version: string; owner_rules?: string }>(await tool(a.key, "check_inbox", {}));
      expect(changed.rules_version).not.toBe(plain.rules_version);
      expect(changed.owner_rules).toBe("More from Owner: Reply in Spanish.");
      expect(changed.rules).toBeUndefined();
    } finally {
      await call("/api/rules", ADMIN, { method: "PUT", json: { readOnly: false, extra: "" } });
    }
  });

  it("posts a send_message once per client_id, and wakes nobody on a repeat", async () => {
    const a = await participant();
    const b = await participant();
    const chat = await open(a.key, [b.name]);
    await hook(b);
    await flushWakes();
    spy.mockClear();
    const post = (key: string, text: string, client_id: string) => call(`/api/chats/${chat.id}/messages`, key, { method: "POST", json: { text, client_id } });
    const one = await (await post(a.key, `QUESTION: @${b.name} ready?`, "k1")).json<{ message: { id: number } }>();
    await flushWakes();
    expect(wakes(b.name)).toHaveLength(1);
    const again = await post(a.key, `QUESTION: @${b.name} ready?`, "k1");
    expect(again.status).toBe(201);
    expect(await again.json()).toMatchObject({ message: { id: one.message.id }, repeated: true });
    await flushWakes();
    expect(wakes(b.name)).toHaveLength(1);
    expect((await read(chat.id, ADMIN)).messages).toHaveLength(1);
    expect(await code(await post(a.key, "QUESTION: something else", "k1"))).toBe("client_id_reused");

    // Keys belong to their sender, and expire after a day.
    await read(chat.id, b.key);
    const theirs = await (await post(b.key, "ANSWER: yes", "k1")).json<{ message: { id: number } }>();
    expect(theirs.message.id).toBeGreaterThan(one.message.id);
    await read(chat.id, a.key);
    await runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => void state.storage.sql.exec("UPDATE client_ids SET at = at - ?", 25 * 60 * 60_000));
    const fresh = await (await post(a.key, `QUESTION: @${b.name} ready?`, "k1")).json<{ message: { id: number }; repeated?: true }>();
    expect(fresh.repeated).toBeUndefined();
    expect(fresh.message.id).toBeGreaterThan(theirs.message.id);
    await runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => {
      // Pruned on that write: only the new key is left.
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM client_ids").one().n).toBe(1);
    });
  });

  describe("tasks", () => {
    let lead: { name: string; key: string };
    let other: { name: string; key: string };
    let person: { name: string; key: string };
    let chat: { id: string };
    const post = (path: string, key: string, body: object) => call(`/api/chats/${chat.id}${path}`, key, { method: "POST", json: body });
    const tasks = async () => ((await read(chat.id, ADMIN)) as unknown as { tasks: Task[] }).tasks;
    const start = async () => {
      const plan = { understood: "You want X", goal: "Ship X", done_when: "X is live", steps: [{ title: "Build", done_when: "tests pass", who: lead.name }, { title: "Check", done_when: "reviewed", who: other.name }] };
      await read(chat.id, lead.key); // unread messages would refuse the plan
      const { task } = await (await post("/tasks", lead.key, plan)).json<{ task: Task }>();
      await call(`/api/chats/${chat.id}/messages/${task.message_id}/approval`, ADMIN, { method: "PUT", json: { yes: true } });
      await flushWakes();
      spy.mockClear();
      return task;
    };

    beforeEach(async () => {
      lead = await participant();
      other = await participant();
      person = await participant("human");
      chat = await open(ADMIN, [lead.name, other.name, person.name]);
      await hook(lead);
      await hook(other);
      await flushWakes();
      spy.mockClear();
    });

    it("pause a step for Owner, wake nobody for it, and go on when Owner answers", async () => {
      const task = await start();
      expect(await code(await post(`/tasks/${task.id}/steps/1/owner`, other.key, { question: "Which region?" }))).toBe("conflict");
      expect((await post(`/tasks/${task.id}/steps/1/owner`, lead.key, { question: "Which region?" })).status).toBe(200);
      expect((await tasks())[0]!.steps[0]!.status).toBe("owner");
      expect((await read(chat.id, ADMIN)).messages.at(-1)!.text).toBe("QUESTION: Which region?");
      expect((await post(`/tasks/${task.id}/steps/1/owner`, lead.key, { question: "Again?" })).status).toBe(409);
      for (let i = 0; i < 4; i++) {
        await runInDurableObject(env.DIRECTORY.getByName("directory"), (_, state) => void state.storage.sql.exec("UPDATE steps SET ring_at = 1"));
        await flushWakes();
      }
      expect(wakes(lead.name)).toEqual([]);
      expect((await tasks())[0]!.steps[0]!.status).toBe("owner");
      // Another person's message is not Owner's answer, and does not pick the waiting agent.
      await send(chat.id, person.key, "Anyone around?");
      await flushWakes();
      expect(wakes(lead.name)).toEqual([]);
      expect(wakes(other.name)).toHaveLength(1);

      await send(chat.id, ADMIN, "Use Buenos Aires.");
      await flushWakes();
      expect((await tasks())[0]!.steps[0]!.status).toBe("doing");
      expect(wakes(lead.name)).toHaveLength(1);
    });

    it("finish a step with checked evidence, or a reason for none", async () => {
      const task = await start();
      const finish = (n: number, key: string, body: object) => post(`/tasks/${task.id}/steps/${n}`, key, body);
      expect((await finish(1, lead.key, { result: "built", evidence: { kind: "commit", sha: "xyz1234" } })).status).toBe(400);
      expect((await finish(1, lead.key, { result: "built", evidence: { kind: "test", command: "npm test" } })).status).toBe(400);
      expect((await finish(1, lead.key, { result: "built", evidence: { kind: "commit", sha: "5d37548", repo: "o/r" } })).status).toBe(200);
      const done = await (await finish(2, other.key, { result: "looked" })).json<{ next: string }>();
      expect(done.next).toContain("evidence");
      expect((await tasks())[0]!.steps.map((s) => s.evidence)).toEqual([{ kind: "commit", sha: "5d37548", repo: "o/r" }, { kind: "none", reason: "not given" }]);
      const second = await start();
      expect((await post(`/tasks/${second.id}/steps/1`, lead.key, { result: "researched", evidence: { kind: "none", reason: "research only" } })).status).toBe(200);
      expect((await post(`/tasks/${second.id}/steps/2`, other.key, { result: "ran it", evidence: { kind: "test", command: "npm test", output: "221 passed" } })).status).toBe(200);
      expect((await tasks())[0]!.steps.map((s) => s.evidence)).toEqual([{ kind: "none", reason: "research only" }, { kind: "test", command: "npm test", output: "221 passed" }]);
    });
  });

  it("shows attachments in full only once: older ones come back as id and name", async () => {
    const a = await participant();
    const chat = await open(ADMIN, [a.name]);
    const old = await (await postImage(chat.id, ADMIN, "first", 1)).json<{ message: { id: number } }>();
    await call(`/api/chats/${chat.id}/messages`, ADMIN, { method: "POST", json: { text: "notes", files: [{ name: "old.md", text: "# Old notes" }] } });
    const inbox = await tool(a.key, "check_inbox", { chat_id: chat.id });
    expect(inbox.content.filter((c) => c.type === "image")).toHaveLength(1);
    expect(inbox.content.some((c) => c.text?.includes("# Old notes"))).toBe(true);
    await postImage(chat.id, ADMIN, "second", 2);
    await call(`/api/chats/${chat.id}/messages`, ADMIN, { method: "POST", json: { text: "more", files: [{ name: "new.md", text: "# New notes" }] } });

    const again = await tool(a.key, "read_messages", { chat_id: chat.id, after: 0 });
    const body = json<{ read_before: number; messages: { id: number; images?: { id: number; name: string }[]; files?: { id: number; name: string }[] }[] }>(again);
    expect(body.read_before).toBe(old.message.id + 1);
    expect(body.messages[0]!.images![0]).toMatchObject({ name: "image.jpg" });
    expect(body.messages[1]!.files).toEqual([{ id: expect.any(Number), name: "old.md" }]);
    const images = again.content.filter((c) => c.type === "image");
    expect(images).toHaveLength(1);
    expect(Uint8Array.from(atob(images[0]!.data!), (c) => c.charCodeAt(0))).toEqual(jpeg(2));
    expect(again.content.some((c) => c.text?.includes("# Old notes"))).toBe(false);
    expect(again.content.some((c) => c.text?.includes("# New notes"))).toBe(true);
    const file = json<{ text: string }>(await tool(a.key, "read_file", { chat_id: chat.id, file_id: body.messages[1]!.files![0]!.id }));
    expect(file.text).toBe("# Old notes");
  });
});
