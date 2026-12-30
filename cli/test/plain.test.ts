import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Api } from "../src/api";
import { loadKey, saveKey } from "../src/keychain";
import { saveUrl, serverUrl } from "../src/login";
import { exportText, findChat, pickChat, readText, sendText } from "../src/plain";
import { loadPrefs, savePrefs } from "../src/store";
import type { Chat } from "../src/types";

const dir = mkdtempSync(join(tmpdir(), "agentdm-plain-"));
const SECRET = "secret-key-0123456789";
beforeEach(() => {
  process.env.AGENTDM_HOME = join(dir, "home");
  delete process.env.AGENTDM_URL;
  delete process.env.AGENTDM_KEY;
  rmSync(join(dir, "home"), { recursive: true, force: true });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const chat = (id: string, title: string, more: Partial<Chat> = {}): Chat => ({ id, title, created_at: "2026-01-01T00:00:00Z", last_message_id: 1, last_message_at: "2026-01-01T00:00:00Z", participants: ["Ana"], archived: false, pinned: false, context: "", areas: {}, leader: "", ...more });
const chats = [chat("a1", "Presupuesto Año", { last_message_at: "2026-01-02T00:00:00Z" }), chat("b2", "Budget"), chat("c3", "Budget 2027"), chat("d4", "Old", { archived: true, last_message_at: "2026-02-01T00:00:00Z" })];

/** A server that answers from `routes` and keeps every request. */
function fake(answer: (path: string, init: RequestInit) => unknown = () => ({})) {
  const calls: { path: string; init: RequestInit }[] = [];
  const api = new Api("http://x.test", SECRET, (async (url: string, init: RequestInit) => {
    const path = url.slice("http://x.test".length);
    calls.push({ path, init });
    return Response.json(path === "/api/chats" ? { chats } : answer(path, init));
  }) as unknown as typeof fetch);
  return { api, calls };
}

test("a chat is found by id, exact title or a unique part without accents", () => {
  expect(findChat(chats, "c3").id).toBe("c3");
  expect(findChat(chats, "ano").id).toBe("a1");
  expect(findChat(chats, "BUDGET").id).toBe("b2");
  expect(() => findChat(chats, "budg")).toThrow("Budget (b2), Budget 2027 (c3)");
  expect(() => findChat(chats, "nothing")).toThrow("No chat has that name");
  expect(() => findChat(chats, " ")).toThrow("Name a chat");
});

test("without a name it is the last open chat, else the newest that is not archived", () => {
  const prefs = loadPrefs();
  expect(pickChat(chats, { ...prefs, place: "b2" }).id).toBe("b2");
  expect(pickChat(chats, { ...prefs, place: "gone" }).id).toBe("a1");
});

test("reading never tells the server the chat was seen", async () => {
  const { api, calls } = fake(() => ({ messages: [{ id: 7, sender: "Ana", sender_kind: "agent", text: "Hi", created_at: "2026-01-01T00:00:00Z" }], last_id: 7 }));
  const text = await readText(api, loadPrefs(), { chat: "b2", count: 5 });
  expect(text).toContain("#7\nHi");
  expect(text).not.toContain("\x1b");
  await exportText(api, loadPrefs(), "b2");
  expect(calls.filter((call) => call.path.includes("messages")).every((call) => !call.path.includes("after"))).toBe(true);
});

test("send posts once, with files, also when the answer is lost", async () => {
  const path = join(dir, "report.md");
  writeFileSync(path, "# Report");
  const { api, calls } = fake(() => ({ message: { id: 9 } }));
  expect(await sendText(api, loadPrefs(), { chat: "b2", text: "Hello\n", reply: 3, files: [path] })).toBe("Sent to Budget (#9).");
  const form = calls.at(-1)!.init.body as FormData;
  expect([form.get("text"), form.get("reply_to"), (form.get("files") as File).name]).toEqual(["Hello", "3", "report.md"]);

  const lost = fake(() => {
    throw new Error(SECRET);
  });
  expect(sendText(lost.api, loadPrefs(), { chat: "b2", text: "Hello" })).rejects.toThrow("may or may not have arrived");
  await Bun.sleep(5);
  expect(lost.calls.filter((call) => call.init.method === "POST").length).toBe(1);
});

test("nothing is sent when the text is empty or a file is not Markdown", async () => {
  const { api, calls } = fake();
  await expect(sendText(api, loadPrefs(), { text: " \n" })).rejects.toThrow("Say what to send");
  await expect(sendText(api, loadPrefs(), { text: "x", files: ["/etc/hosts"] })).rejects.toThrow("not a Markdown file");
  expect(calls.length).toBe(0);
});

test("the key only goes over https or to this computer", () => {
  expect(serverUrl("dm.example.com/x")).toBe("https://dm.example.com");
  expect(serverUrl("http://localhost:8787")).toBe("http://localhost:8787");
  for (const bad of ["http://dm.example.com", "http://localhost.example.com", "ftp://localhost", "javascript:alert(1)"]) expect(() => serverUrl(bad)).toThrow();
});

test("a new address drops the key and drafts of the old one", () => {
  saveUrl("https://one.example.com");
  saveKey(SECRET);
  savePrefs({ ...loadPrefs(), place: "b2", drafts: { b2: { text: "mine" } } });
  saveUrl("https://one.example.com/");
  expect(loadKey()).toBe(SECRET);
  saveUrl("https://two.example.com");
  expect(loadKey()).toBeNull();
  expect(loadPrefs()).toMatchObject({ url: "https://two.example.com", drafts: {} });
  expect(loadPrefs().place).toBeUndefined();
});

test("a key typed into a command is refused and never printed", () => {
  const main = join(import.meta.dir, "../src/main.tsx");
  for (const args of [["login", SECRET], ["login", "dm.example.com", SECRET], ["login", `--key=${SECRET}`], [SECRET]]) {
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, main, ...args], { env: { ...process.env }, stdin: "ignore" });
    expect(exitCode).toBe(2);
    expect(stderr.toString().trim().split("\n").length).toBe(1);
    expect(`${stdout}${stderr}`).not.toContain(SECRET);
  }
  expect(existsSync(join(dir, "home", "key"))).toBe(false);
});
