import { afterEach, beforeEach, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Instance, render } from "ink";
import { Api } from "../src/api";
import { lineWidth } from "../src/lines";
import { Model } from "../src/model";
import { forgetPrefs, loadPrefs } from "../src/store";
import { App, hearTerminal } from "../src/ui/app";
import { List, ModelProvider } from "../src/ui/kit";
import { canResend, cardState } from "../src/ui/message";
import type { Task } from "../src/types";

const stripANSI = (text: string): string => (Bun as { stripANSI?: (s: string) => string }).stripANSI?.(text) ?? text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");

const KEY = "owner-key-never-shown";
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 29, 12, minutes)).toISOString();

/** The Worker's answers for three chats, and every request made. */
function server() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const messages = [
    { id: 1, sender: "Owner", sender_kind: "human", text: "Is it ready?", created_at: at(1) },
    { id: 2, sender: "Duet", sender_kind: "agent", text: "FYI: evil \x1b[2J\x1b]52;c;aGk=\x07 text", created_at: at(2) },
    { id: 3, sender: "Duet", sender_kind: "agent", text: "QUESTION: Push it?", created_at: at(3), approval: { action: "Push abc to main", target: "the app", expires_at: "2999-01-01T00:00:00Z" } },
  ];
  const chat = (id: string, title: string) => ({ id, title, created_at: at(0), last_message_id: 3, last_message_at: at(3), participants: ["Duet"], archived: false, pinned: false, context: "", areas: {}, leader: "" });
  const chats = [chat("c1", "group chat"), chat("c2", "Second room"), chat("c3", "Third room")];
  let refuse = false;
  const marks = { compactions: [] as { from_id: number; upto_id: number; by: string; at: string }[], compacting: null };
  const fetcher = (async (url: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    const method = init.method ?? "GET";
    calls.push({ method, path: pathname, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
    if (pathname === "/api/chats") return Response.json({ chats });
    if (pathname === "/api/participants") return Response.json({ participants: [{ name: "Duet", kind: "agent", label: "Claude Duet", wakes: true, pinged: false }] });
    if (pathname.endsWith("/titles")) return Response.json({ titles: {}, more: false });
    if (pathname.endsWith("/messages") && method === "POST") {
      if (refuse) throw new Error("offline");
      const message = { id: messages.length + 1, sender: "Owner", sender_kind: "human", created_at: at(9), ...(calls.at(-1)!.body as { text: string }) };
      messages.push(message);
      return Response.json({ message }, { status: 201 });
    }
    if (pathname.endsWith("/messages")) {
      const after = Number(searchParams.get("after") ?? 0);
      const page = messages.filter((message) => message.id > after);
      if (!page.length) await new Promise((resolve) => init.signal!.addEventListener("abort", resolve));
      return Response.json({ messages: page, last_id: messages.length, seen: {}, reactions: {}, asks: [], approvals: {}, tasks: [], ...marks });
    }
    if (pathname.endsWith("/memory")) return Response.json({ summary: { upto_id: 2, sections: [{ title: "Start", from_id: 1, to_id: 2, text: "Asked if it is ready." }] }, facts: [], conflicts: [], total: 0 });
    if (pathname.endsWith("/context")) return Response.json({ parts: [{ name: "rules", chars: 1000 }, { name: "messages", chars: 3000 }, { name: "files", chars: 0 }], total: 4000, messages: 3, images: 0, gathered: { messages: 2, chars: 90 }, auto: { messages: 60, chars: 24000 } });
    if (pathname.endsWith("/compact")) return refuse ? Response.json({ error: { code: "nothing_to_compact", message: "Nothing to summarise." } }, { status: 409 }) : Response.json({ who: "Duet" }, { status: 201 });
    if (pathname.endsWith("/approval") && method === "PUT") return Response.json({ ok: true });
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;
  /** Someone writes, which answers the next read at once. */
  const wake = () => void messages.push({ id: messages.length + 1, sender: "Duet", sender_kind: "agent", text: "FYI: ok", created_at: at(5) });
  return { calls, marks, wake, fetcher, refuse: (on: boolean) => void (refuse = on) };
}

let dir = "";
let app: Instance;
let model: Model;
let deafen: () => void;
let backend: ReturnType<typeof server>;
let everything = "";
let frame = "";
const stdout = Object.assign(new EventEmitter(), { columns: 120, rows: 40, isTTY: true, write: (data: string) => { everything += data; if (data.includes("\n")) frame = data; return true; } });
const stdin = Object.assign(new EventEmitter(), { isTTY: true, queue: [] as string[], setRawMode() {}, setEncoding() {}, ref() {}, unref() {}, resume() {}, pause() {}, read(): string | null { return stdin.queue.shift() ?? null; } });

const settle = (ms = 60) => Bun.sleep(ms);
async function type(...keys: string[]) {
  for (const key of keys) {
    stdin.queue.push(key);
    stdin.emit("readable");
    await settle(40);
  }
}
async function until(text: string) {
  for (let i = 0; i < 60 && !stripANSI(frame).includes(text); i++) await settle(30);
  expect(stripANSI(frame)).toContain(text);
}
async function resize(columns: number, rows = 40) {
  stdout.columns = columns;
  stdout.rows = rows;
  stdout.emit("resize");
  await settle(120);
}
const answers = () => backend.calls.filter((call) => call.path.endsWith("/approval"));
const sent = () => backend.calls.filter((call) => call.method === "POST" && call.path.endsWith("/messages"));
const ESC = "\x1b";

beforeEach(async () => {
  stdin.queue = [];
  dir = mkdtempSync(join(tmpdir(), "agentdm-"));
  process.env.AGENTDM_HOME = dir;
  backend = server();
  everything = frame = "";
  stdout.columns = 120;
  stdout.rows = 40;
  model = new Model(new Api("http://dm.test", KEY, backend.fetcher), { ...loadPrefs(), place: "c1" });
  app = render(<ModelProvider value={model}><App /></ModelProvider>, { stdout: stdout as never, stdin: stdin as never, exitOnCtrlC: false, interactive: true, patchConsole: false });
  deafen = hearTerminal(stdin, model);
  void model.start();
  await until("Push abc to main");
});
afterEach(() => {
  model.stop();
  app.unmount();
  deafen();
  rmSync(dir, { recursive: true, force: true });
});

test("no message can steer the terminal, and the key is never drawn or saved", async () => {
  expect(everything).not.toContain("\x1b]52");
  expect(everything).not.toContain(KEY);
  await type("draft");
  model.keepNow();
  expect(readFileSync(join(dir, "state.json"), "utf8")).not.toContain(KEY);
});

test("nothing typed in the message box answers a card", async () => {
  await type("y", "y", "\r", "yes", "\r", "/yes", "\r");
  expect(sent().map((call) => (call.body as { text: string }).text)).toEqual(["yy", "yes"]);
  expect(answers()).toEqual([]);
});

test("a card takes selecting it and the same key twice", async () => {
  await type(ESC);
  await settle(80);
  expect(model.session.selected).toBe(3);
  await type("y", "e", ESC);
  await settle(80);
  await type("y", "n");
  expect(answers()).toEqual([]);
  await type("n", "n");
  expect(answers()).toEqual([{ method: "PUT", path: "/api/chats/c1/messages/3/approval", body: { yes: false } }]);
});

test("a replaced card cannot be answered, and a refused one can be sent again", () => {
  const card = { action: "x", target: "y", expires_at: "2999-01-01T00:00:00Z" };
  const plan = (status: Task["status"]): Task => ({ id: 1, message_id: 1, by: "Duet", goal: "", done_when: "", status, steps: [] });
  expect(cardState({ ...card, replaced_by: 9 })).toBe("replaced");
  expect(cardState(card, plan("stopped"))).toBe("stopped");
  expect(cardState({ ...card, answer: "yes" }, plan("stopped"))).toBe("yes");
  expect([cardState(card), cardState({ ...card, answer: "no" }), cardState({ ...card, replaced_by: 9 })].map(canResend)).toEqual([false, true, false]);
});

test("a step that waits for a lesson says so, and can be tried again", async () => {
  const step = { n: 1, title: "Build", done_when: "tests pass", who: "Duet", status: "held", failed: 3, recurred: 1, failures: [{ by: "Duet", reason: "disk full", at: "2026-01-01T00:00:00Z" }] };
  Object.assign(model.session.marks, { tasks: [{ id: 7, message_id: 3, by: "Duet", goal: "g", done_when: "d", status: "active", steps: [step] }] });
  model.session.selected = 3;
  model.focus = "thread";
  model.changed();
  await until("Waiting for a lesson");
  expect(frame).toContain("failed 3×");
  expect(frame).toContain("1 after a lesson");
  expect(frame).toContain("Step 1 of 1");
  await type("t");
  expect(backend.calls).toContainEqual({ method: "POST", path: "/api/chats/c1/tasks/7", body: { action: "retry" } });
});

for (const columns of [120, 80, 50]) {
  test(`at ${columns} columns the chat list is one key away and nothing is wider than the window`, async () => {
    await type("my draft");
    await resize(columns, 24);
    const wide = (text: string) => Math.max(...stripANSI(text).split("\n").map((line) => lineWidth([{ t: line.trimEnd() }])));
    expect(wide(frame)).toBeLessThanOrEqual(columns);
    expect(frame).toContain("my draft");
    await type("\x0b", "second");
    await until("Second room");
    expect(wide(frame)).toBeLessThanOrEqual(columns);
    await type("\r");
    await settle(100);
    expect(model.session.chatId).toBe("c2");
    model.open("c1");
    expect(model.session.box.text).toBe("my draft");
  });
}

test("a failed send keeps the message and does not send it again by itself", async () => {
  backend.refuse(true);
  await type("hello", "\r");
  await until("Your message is still here");
  expect(model.session.box.text).toBe("hello");
  backend.refuse(false);
  await settle(200);
  expect(sent().length).toBe(1);
  await type("\r");
  await settle(100);
  expect(sent().length).toBe(2);
  expect(model.session.box.text).toBe("");
});

test("a window in the back stops telling the server that Owner is looking", async () => {
  await type("\x1b[O");
  const before = backend.calls.length;
  await settle(200);
  expect(model.present).toBe(false);
  expect(backend.calls.length).toBe(before);
  await type("\x1b[I");
  expect(model.present).toBe(true);
  expect(backend.calls.slice(before).some((call) => call.path.endsWith("/messages"))).toBe(true);
  expect(model.session.box.text).toBe("");
});

/** Sends what a terminal sends for the mouse over the first place `text` is drawn. */
async function mouse(text: string, code = 0) {
  await settle(60);
  const lines = stripANSI(frame).split("\n");
  const y = lines.findIndex((line) => line.includes(text));
  expect(y).toBeGreaterThanOrEqual(0);
  const x = lineWidth([{ t: lines[y]!.slice(0, lines[y]!.indexOf(text)) }]) + 1;
  const at = `${x};${y + 1}`;
  await type(`\x1b[<${code};${at}M`, ...(code ? [] : [`\x1b[<0;${at}m`]));
}

test("a click opens a chat, runs a menu item and presses a button, and no report is typed", async () => {
  await mouse("Second room");
  await settle(100);
  expect(model.session.chatId).toBe("c2");
  await mouse("menu");
  await until("◉ Chats");
  await settle(400);
  await mouse("○ System");
  await until("Light or dark");
  const before = model.mode;
  await mouse("Light or dark");
  expect(model.mode).not.toBe(before);
  expect(model.screens).toEqual([]);
  await type("hi", "\x1b[<35;3", ";4M"); // a report cut in half
  expect(model.session.box.text).toBe("hi");
  await settle(400);
  await mouse("Send");
  await settle(100);
  expect(sent().length).toBe(1);
});

test("armed Yes survives focus change and sends one approval like the web app", async () => {
  await type(ESC);
  await settle(80);
  await type("y");
  await until("Click it or press y again");
  await type("\t"); // message box
  await settle(80);
  expect(model.focus).toBe("box");
  await type("\t"); // back to thread, last message selected
  await settle(80);
  await type("y");
  await settle(120);
  expect(answers()).toEqual([{ method: "PUT", path: "/api/chats/c1/messages/3/approval", body: { yes: true } }]);
  expect(stripANSI(frame)).toContain("Yes sent.");
});

test("armed No survives switching panes", async () => {
  await type(ESC);
  await settle(80);
  await type("n");
  await until("Click it or press n again");
  model.openSide("c2");
  await settle(100);
  model.open("c1");
  await until("Push abc to main");
  await settle(80);
  expect(model.session.approvalArmed?.choice).toBe("n");
  await type("n");
  await settle(120);
  expect(answers()).toEqual([{ method: "PUT", path: "/api/chats/c1/messages/3/approval", body: { yes: false } }]);
});

test("a half given Yes is not sent by typing in the box, nor from another message", async () => {
  await type(ESC, "y", "\t", "y");
  expect(model.session.box.text).toBe("y");
  await type(ESC, "\x1b[A", "\x1b[A", "y");
  expect(model.session.selected).not.toBe(3);
  expect(answers()).toEqual([]);
});

test("Enter opens the menu under the message, arrows move in it, and r replies", async () => {
  await type(ESC, "\r");
  await until("▸ Reply");
  expect(stripANSI(frame)).toContain("QUESTION: Push it?");
  await type("\x1b[B");
  await until("▸ React");
  expect(model.session.selected).toBe(3);
  await type("\r");
  await until("▸ 👍");
  await type("\r");
  expect(model.session.actionMenu).toBeNull();
  expect(backend.calls.some((call) => call.path.endsWith("/messages/3/reaction") || JSON.stringify(call.body ?? "").includes("👍"))).toBe(true);
  await type("\r", ESC);
  expect(model.session.actionMenu).toBeNull();
  expect(model.focus).toBe("thread");
  await type("r");
  expect(model.session.reply?.id).toBe(3);
  expect(model.focus).toBe("box");
});

test("the menu is on screen in a small window, and an item can be clicked", async () => {
  await resize(80, 16);
  await type(ESC, "\r");
  await until("▸ Reply");
  await mouse("React");
  await until("▸ 👍");
});

test("a card takes two separate clicks on Yes, and a double click is not a yes", async () => {
  await mouse("Yes");
  expect(model.session.selected).toBe(3);
  await mouse("y Yes");
  expect(answers()).toEqual([]);
  await settle(450);
  await mouse("y Yes");
  await settle(80);
  expect(answers()).toEqual([{ method: "PUT", path: "/api/chats/c1/messages/3/approval", body: { yes: true } }]);
});

test("a click right after a screen opens does nothing", async () => {
  model.push(null);
  model.pop();
  await mouse("Second room");
  expect(model.session.chatId).toBe("c1");
});

test("the menu puts every shortcut in one column, under headings, and Enter runs the item under the cursor", async () => {
  await type("\x0f");
  await until("◉ Chats");
  await settle(250);
  await type("\x1b[C");
  await until("/delete");
  const lines = stripANSI(frame).split("\n");
  const column = (key: string) => lines.find((line) => line.includes(key))!.indexOf(key);
  expect(new Set(["Ctrl+T", "/transcript", "/undo-compact", "/delete"].map(column)).size).toBe(1);
  await resize(50, 20);
  expect(stripANSI(frame)).toContain("Your messages");
  await type("\x1b[B", "\r");
  await until("With Duet");
});

test("Ctrl+C leaves from a menu too", async () => {
  let left = 0;
  model.onExit = () => void left++;
  await type("\x0f");
  await until("◉ Chats");
  await type("\x03");
  expect(left).toBe(1);
});

test("wheel turns that arrive together all count", async () => {
  model.push(<List items={Array.from({ length: 60 }, (_, i) => ({ id: `${i}`, title: `row ${i}.` }))} width={40} height={10} />);
  await until("row 0.");
  await type("\x1b[<65;5;5M".repeat(3));
  await until("row 18.");
  expect(stripANSI(frame)).not.toContain("row 8.");
});

test("two windows keep each other's drafts, and none comes back after logging out", async () => {
  const other = new Model(model.api, loadPrefs());
  model.session.setBox({ text: "from one", at: 8 });
  model.keepNow();
  other.prefs.drafts.c2 = { text: "from two" };
  other.set({ alerts: true });
  model.keepNow();
  expect(loadPrefs()).toMatchObject({ alerts: true, drafts: { c1: { text: "from one" }, c2: { text: "from two" } } });
  forgetPrefs();
  model.session.setBox({ text: "from one, later", at: 0 });
  model.keepNow();
  other.keepNow();
  expect(loadPrefs().drafts).toEqual({});
});

test("the context is measured, compacted with a note, and a summary opens and is undone", async () => {
  await until("Is it ready?");
  await type("/context", "\r");
  await until("4,000 characters");
  expect(stripANSI(frame)).toContain("75%");
  await type(ESC);

  const asked = () => backend.calls.filter((call) => call.path.endsWith("/compact"));
  // It always asks who first, so a slip in the menu wakes nobody.
  backend.refuse(true);
  await type("/compact keep the prices", "\r");
  await until("Who summarises");
  expect(stripANSI(frame)).toContain("● Duet");
  expect(asked()).toHaveLength(0);
  await type("\x13");
  await until("Nothing to summarise.");
  backend.refuse(false);
  await type("\x13");
  await until("Duet is on it.");
  expect(asked().at(-1)!.body).toMatchObject({ note: "keep the prices", agent: "Duet" });
  expect(new Date((asked().at(-1)!.body as { since: string }).since).getHours()).toBe(0);

  await type("/undo-compact", "\r");
  await until("There is no summary to undo.");
  model.session.marks = { ...model.session.marks, compactions: [{ from_id: 1, upto_id: 2, by: "Duet", at: at(4) }] };
  model.changed();
  await until("▸ Duet summarised messages 1 to 2");
  model.focus = "thread";
  model.session.selected = 2;
  model.changed();
  await type("v");
  await until("Asked if it is ready.");
  await type("u");
  await until("Undo the summary of messages 1 to 2");
  await type("\x1b[B", "\r");
  await settle();
  expect(backend.calls.filter((call) => call.method === "DELETE").map((call) => call.path)).toEqual(["/api/chats/c1/summary"]);
});

test("a summary shows while it is made and when it is done, and the panel of turns opens with its key", async () => {
  await until("~1k tokens");
  expect(stripANSI(frame)).not.toContain("Your messages");
  await type("\x14");
  await until("Your messages");
  await type("\r");
  await settle();
  expect(model.session.selected).toBe(1);
  expect(stripANSI(frame)).not.toContain("Your messages");

  const { marks } = backend;
  Object.assign(marks, { compacting: { upto_id: 2, at: new Date().toISOString(), who: "Duet" } });
  model.session.marks = { ...model.session.marks, compacting: marks.compacting };
  model.changed();
  await until("Duet is summarising up to message 2");
  Object.assign(marks, { compacting: null, compactions: [{ from_id: 1, upto_id: 2, by: "Duet", at: at(4) }] });
  backend.wake();
  model.session.pause();
  void model.session.start();
  await until("✓ Duet summarised messages 1 to 2.");
  await mouse("✓ Duet summarised");
  await until("Asked if it is ready.");
  expect(stripANSI(frame)).not.toContain("✓ Duet summarised");
});

test("Tab writes the command, Enter runs it, and the key that opened a screen closes it", async () => {
  await until("Is it ready?");
  await type("/compa", "\t");
  expect(model.session.box.text).toBe("/compact ");
  expect(model.screens.length).toBe(0);
  model.session.setBox({ text: "", at: 0 });
  await type("/hel", "\r");
  expect(model.screens.length).toBe(1);
  await type("\x07");
  expect(model.screens.length).toBe(0);
  for (const key of ["\x0f", "\x18"]) {
    await type(key);
    expect(model.screens.length).toBe(1);
    await type(key);
    expect(model.screens.length).toBe(0);
  }
  for (const key of ["\x19", "\x02"]) {
    await type(key);
    await until("Attached to this message");
    await type("\x1b");
    await settle(60);
    expect(model.screens.length).toBe(0);
  }
});

test("chats open side by side, numbers move between them, and only those on screen are read", async () => {
  model.openSide("c2");
  model.openSide("c3");
  await resize(160);
  await until("3/3 Third room");
  expect(stripANSI(frame)).toContain("1/3 group chat");
  await type("\x1b2", "\x1b9"); // his @ goes in the box, and there is no ninth chat
  expect(model.session.box.text).toBe("@");
  await until("There is no open chat 9");

  await resize(60);
  expect(stripANSI(frame)).not.toContain("group chat");
  expect(model.panes.map((pane) => pane.live)).toEqual([false, false, true]);
  await type("\x7f", ESC);
  await settle(80);
  await type("1");
  await until("1/3 group chat");
  await settle(80);
  expect(model.panes.map((pane) => pane.live)).toEqual([true, false, false]);
  await type("7", "\x0c"); // typed as text, then Ctrl+L
  await until("2/3 Second room");
  expect(model.panes[0]!.box.text).toBe("7");

  model.keepNow();
  expect(new Model(model.api, { ...loadPrefs(), place: "c1" }).panes.map((pane) => pane.chatId)).toEqual(["c1", "c2", "c3"]);
  expect(new Model(model.api, { ...loadPrefs(), place: "c1", side: "c3" }).panes.map((pane) => pane.chatId)).toEqual(["c1", "c3"]);
  await type("/close-side", "\r");
  expect([model.panes.map((pane) => pane.chatId), model.session.chatId]).toEqual([["c1", "c3"], "c3"]);
  model.gone("c1");
  expect([model.panes.map((pane) => pane.chatId), model.session.chatId]).toEqual([["c3"], "c3"]);
});

test("a failed message stays, and Enter sends it again under the same client_id", async () => {
  backend.refuse(true);
  await type("hello", "\r");
  await until("Your message is still here");
  backend.refuse(false);
  await type("\r");
  await settle(200);
  const ids = sent().map((call) => (call.body as { client_id: string }).client_id);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).toBe(ids[0]!);
  expect(model.prefs.drafts.c1).toBeUndefined();
});
