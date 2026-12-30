import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanup, render } from "ink-testing-library";
import { Api } from "../src/api";
import { Model } from "../src/model";
import { openPeople } from "../src/screens/people";
import { openRules } from "../src/screens/rules";
import { openSessions } from "../src/screens/sessions";
import { type App, appOf, APPS, connectionRows, HOOK_ASK, invitePrompt, recordingRows, type Row, setupText } from "../src/setup";
import type { Person } from "../src/types";
import { ActiveContext, ModelProvider, useModel } from "../src/ui/kit";

process.env.AGENTDM_HOME = mkdtempSync(join(tmpdir(), "agentdm-"));
const ORIGIN = "http://x.test";
const KEY = "made-up-key";

// The web app's own functions, run with stand-ins for the page.
const source = readFileSync(join(import.meta.dir, "../../public/app.js"), "utf8");
const part = (from: string, to: string) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
let shown: Row[] = [];
const web = new Function("location", "showRows", "matchMedia", "ask", "guard", "$", "api", `
  ${part("const setupText", "// Only the steps")}
  ${part("function showKey(", "function showRows(")}
  ${part("function invitePrompt(", "function createInvite(")}
  ${part("const installHooks", "/* ---------- wiring")}
  return { setupText, showKey, invitePrompt, setUpRecording };`)(
  { origin: ORIGIN }, (_: string, rows: Row[]) => (shown = rows), () => ({ matches: true }), async () => true, (_: unknown, __: string, run: () => Promise<void>) => run(), () => null, async () => ({ key: KEY }));

test("setup texts are the web app's", async () => {
  expect(setupText("Ana")).toBe(web.setupText("Ana"));
  expect(readFileSync(join(import.meta.dir, "../../public/index.html"), "utf8")).toContain(HOOK_ASK);
  for (const role of ["session", "guest"] as const) {
    const made = { name: "Fix", role, key: KEY };
    expect(invitePrompt(ORIGIN, made, { id: "c1", title: "Shop" })).toBe(web.invitePrompt(made, { id: "c1", title: "Shop" }));
  }
  await web.setUpRecording();
  expect(recordingRows(ORIGIN, KEY)).toEqual(shown);
  for (const app of Object.keys(APPS) as App[]) {
    web.showKey({ participant: { name: "Ana" }, key: KEY }, app);
    const rows = connectionRows(ORIGIN, "Ana", KEY, app);
    if (app !== "cursor") expect(rows).toEqual(shown);
    else {
      expect(rows.slice(0, 2).map((row) => row.value)).toEqual(shown.map((row) => row.value));
      const config = new URL(rows[2]!.value).searchParams.get("config")!;
      expect(JSON.parse(atob(config))).toEqual({ url: `${ORIGIN}/mcp`, headers: { Authorization: `Bearer ${KEY}` } });
    }
  }
});

const person = (name: string, more: Partial<Person> = {}): Person => ({ name, kind: "agent", label: null, wakes: false, pinged: false, ...more });
test("the setup steps follow the app", () => {
  expect([person("Engineer", { label: "Grok Bot" }), person("Claude Code Mac"), person("Claude"), person("Bot"), person("Ana", { kind: "human" })].map(appOf)).toEqual(["grok", "code", "duet", "other", "human"]);
});

const chat = { id: "c1", title: "Shop", created_at: "", last_message_id: 0, last_message_at: null, participants: ["Claude Duet"], archived: false, pinned: false, context: "", areas: { "Claude Duet": "sales" }, leader: "Claude Duet" };
const people = [person("Engineer", { label: "Grok Bot" }), person("Claude Duet", { wakes: true }), person("Fix", { seat: "guest" })];
const answers: Record<string, unknown> = {
  "GET /api/chats": { chats: [chat] },
  "GET /api/participants": { participants: people },
  "POST /api/participants": { participant: { name: "Nova" }, key: KEY },
  "GET /api/rules": { readOnly: true, extra: "Be kind" },
  "PUT /api/rules": {},
  "GET /api/approval-rules": { rules: [{ id: 1, enabled: true, chat_id: "c1", repo: "me/shop", branch: "main" }] },
  "GET /api/transcripts": { sessions: [{ session: "s1", tool: "Claude Code", place: "shop", started: "Fix the cart", at: 1 }] },
  "GET /api/transcripts/s1": { entries: Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? "agent" : "you", text: `entry ${i}`, at: 1 })) },
  "POST /api/recorder": { key: KEY },
};
const wait = () => new Promise((done) => setTimeout(done, 60));
function Top() {
  const model = useModel();
  return <ActiveContext.Provider value={true}>{model.screens.at(-1)}</ActiveContext.Provider>;
}
async function start(open: (model: Model) => void) {
  const calls: string[] = [];
  const model = new Model(new Api(ORIGIN, "test-key", (async (url: string, { method, body }: RequestInit) => {
    const call = `${method} ${new URL(url).pathname}`;
    calls.push(body ? `${call} ${body}` : call);
    return call in answers ? Response.json(answers[call]) : Response.json({ error: { message: "No such chat." } }, { status: 404 });
  }) as unknown as typeof fetch), { enterSends: true, alerts: false, sidebar: true, motion: false, mouse: true, drafts: {}, place: "c1" });
  await model.refresh();
  open(model);
  const app = render(<ModelProvider value={model}><Top /></ModelProvider>);
  await wait();
  const type = async (...keys: string[]) => {
    for (const key of keys) {
      app.stdin.write(key);
      await wait();
    }
  };
  return { calls, model, type, frame: () => app.lastFrame()!, frames: () => app.frames.join("") };
}
afterEach(cleanup);
const DOWN = "\x1b[B";

test("a new key stays on screen when adding to the chat fails, and no list shows it", async () => {
  const { calls, type, frame, frames } = await start((model) => openPeople(model, "c1"));
  expect(frame()).toContain("In this chat, leader · Wakes on new messages · Responsible for: sales");
  expect(frame()).toContain("Invited to one chat");
  await type("\r", DOWN, "\r", "Nova");
  expect(frames()).not.toContain(KEY);
  await type("\r", "\r");
  await wait();
  expect(calls).toContain('POST /api/participants {"name":"Nova","kind":"agent","label":"Claude Duet"}');
  expect(calls).toContain('POST /api/chats/c1/participants {"name":"Nova"}');
  expect(frame()).toContain("Copy this now. It will not be shown again.");
  expect(frame()).toContain(KEY);
  expect(frame()).toContain("No such chat.");
  await type("\x1b");
  expect(frame()).toContain("Add to this chat");
  expect(frame()).not.toContain(KEY);
});

test("rules: read-only keeps the other rule, and a chat has its title", async () => {
  const { calls, type, frame } = await start(openRules);
  expect(frame()).toContain("[x] Read-only");
  expect(frame()).toContain("Shop · c1");
  await type("\r");
  expect(calls).toContain('PUT /api/rules {"readOnly":false,"extra":"Be kind"}');
});

test("a session opens at its end, and a new recording key asks first", async () => {
  const { calls, type, frame } = await start(openSessions);
  await type("\r");
  expect(frame()).toContain("entry 59");
  await type("\x1b", "s");
  expect(frame()).toContain("Make a new recording key?");
  expect(calls).not.toContain("POST /api/recorder");
});
