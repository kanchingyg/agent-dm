import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "ink-testing-library";
import { useEffect } from "react";
import { Api } from "../src/api";
import { type Edit, newLine, press } from "../src/edit";
import { plainText } from "../src/lines";
import { Model } from "../src/model";
import { memoryMarkdown } from "../src/screens/room";
import { near, openFolder, view } from "../src/screens/folder";
import { THEMES } from "../src/theme";
import type { Chat } from "../src/types";
import { App } from "../src/ui/app";
import { ModelProvider, useModel } from "../src/ui/kit";

const home = mkdtempSync(join(tmpdir(), "agentdm-test-"));
const oldHome = process.env.AGENTDM_HOME;
const oldEditor = process.env.EDITOR;
process.env.AGENTDM_HOME = home;
delete process.env.EDITOR;
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  if (oldHome === undefined) delete process.env.AGENTDM_HOME;
  else process.env.AGENTDM_HOME = oldHome;
  if (oldEditor !== undefined) process.env.EDITOR = oldEditor;
});

test("a saved file stays in its folder and never replaces another", () => {
  mkdirSync(join(home, "Downloads"));
  const run = `const { saveFile } = await import(${JSON.stringify(join(import.meta.dir, "../src/save.ts"))});
    console.log(JSON.stringify(["a.md", "a.md", "a.md", "../../up.md", "/etc/x.md", "..", "", "${"n".repeat(300)}.md"].map((name) => saveFile(name, "x"))));`;
  const child = Bun.spawnSync([process.execPath, "-e", run], { env: { ...process.env, HOME: home }, cwd: home });
  const paths = JSON.parse(child.stdout.toString()) as string[];
  const folder = join(home, "Downloads");
  expect(paths.slice(0, 7)).toEqual(["a.md", "a 2.md", "a 3.md", "up.md", "etc x.md", "file", "file 2"].map((name) => join(folder, name)));
  expect(readdirSync(folder)).toHaveLength(8);
});

test("memory says where each fact comes from, and names messages", () => {
  const fact = { id: 1, kind: "fact" as const, claim: "Price", value: "10", status: "guess" as const, by: "Duet", message_id: 7 };
  const text = memoryMarkdown({ facts: [fact], conflicts: [[fact, { ...fact, status: "decided", value: "12" }]], total: 5, summary: { upto_id: 9, sections: [{ title: "Goal", text: "Sell", owner_said: [{ id: 3, text: "Yes" }] }] } });
  expect(text).toBe("## May contradict\n\n- **Price:** 10 · guess · Duet · message 7\n- **Price:** 12 · you decided · Duet · message 7\n\n## What this room knows (newest 1 of 5)\n\n- **Price:** 10 · guess · Duet · message 7\n\n## Summary up to message 9\n\n### Goal\n\nSell\n\nYou, message 3: Yes");
});

test("a key on the lines near the caret does the same as on the whole text", () => {
  const text = "\n\nuno dos tres cuatro cinco\n- á\n\n1. b\n2. c\n\n" + "larga ".repeat(20) + "\nfin\n";
  const keys = [{ upArrow: true }, { downArrow: true }, { leftArrow: true }, { rightArrow: true }, { backspace: true }, { delete: true }, { end: true }];
  for (let at = 0; at <= text.length; at++) {
    for (const key of keys) expect(near({ text, at }, 2, (part) => press(part, "", key, 12))).toEqual(press({ text, at }, "", key, 12));
    expect(near({ text, at }, 2, newLine)).toEqual(newLine({ text, at }));
  }
});

test("the caret always shows, and the text moves only when it must", () => {
  const text = Array.from({ length: 100 }, (_, i) => `row ${i}`).join("\n");
  const at = (row: number) => text.indexOf(`row ${row}\n`);
  const show = (value: Edit, top: number) => view(value, top, 20, 10, THEMES.dark);
  const down = show({ text, at: at(50) }, 0);
  expect(plainText(down.lines).split("\n")).toEqual(Array.from({ length: 10 }, (_, i) => `row ${41 + i}`));
  expect(show({ text, at: at(45) }, down.top).top).toBe(down.top);
  expect(show({ text, at: at(30) }, down.top).top).toBe(at(30));
});

const wait = () => Bun.sleep(90);
const file = (version: number, text: string, by = "Owner") => ({ id: 1, name: "ledger.md", version, updated_at: "2026-01-01T00:00:00Z", updated_by: by, text });

function Top() {
  const model = useModel();
  return model.screens.at(-1);
}

/** Opens the folder of a pretend server, then its first file. */
async function opened(Shown: () => React.ReactNode = Top) {
  const versions = [file(1, "first"), file(2, "second")];
  const fetcher = (async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const last = versions.at(-1)!;
    const answer = (body: unknown, status = 200) => Response.json(body, { status });
    if (init.method === "PUT") {
      const body = JSON.parse(String(init.body)) as { text: string; version: number };
      if (body.version !== last.version) return answer({ error: { code: "conflict", message: "changed" } }, 409);
      versions.push(file(last.version + 1, body.text));
      return answer(versions.at(-1));
    }
    if (url.pathname.endsWith("/history")) return answer({ history: [...versions].reverse() });
    if (url.pathname.endsWith("/folder")) return answer({ files: [last] });
    return answer(versions.find((one) => String(one.version) === url.searchParams.get("version")) ?? last);
  }) as unknown as typeof fetch;
  const model = new Model(new Api("http://x.test", "test-key", fetcher), { enterSends: true, alerts: false, sidebar: true, motion: false, mouse: true, drafts: {} });
  openFolder(model, { id: "c", title: "Chat" } as Chat);
  const app = render(<ModelProvider value={model}><Shown /></ModelProvider>);
  const type = async (...keys: string[]) => {
    for (const key of keys) {
      app.stdin.write(key);
      await wait();
    }
  };
  await wait();
  await type("\x1b[B", "\r");
  const stripANSI = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
  return { model, app, type, versions, shown: () => stripANSI(app.lastFrame() ?? "").replace(/[│\s]+/g, " ") };
}

test("a save someone else beat keeps the text, shows their copy, then may save over it", async () => {
  const { app, type, versions, shown } = await opened();
  expect(shown()).toContain("Version 2 · Owner");
  versions.push(file(3, "theirs", "Duet"));
  await type("mine ", "\x13");
  expect(shown()).toContain("Someone else saved this file.");
  expect(shown()).toContain("mine second");
  expect(versions).toHaveLength(3);
  await type("\x0f");
  expect(shown()).toContain("theirs");
  app.stdin.write("\x1b");
  await Bun.sleep(150);
  expect(shown()).toContain("mine second");
  await type("\x13");
  expect(versions.at(-1)).toMatchObject({ version: 4, text: "mine second" });
  app.unmount();
});

test("leaving with unsaved text asks first, and an old version can be brought back", async () => {
  const { app, type, versions, shown, model } = await opened();
  await type("\x12", "\x1b[B", "\r");
  expect(shown()).toContain("Showing version 1 by Owner.");
  app.stdin.write("\x1b");
  await Bun.sleep(150);
  expect(shown()).toContain("Your text that is not saved will be lost.");
  await type("\r");
  expect(shown()).toContain("first");
  await type("\x13");
  expect(versions.at(-1)).toMatchObject({ version: 3, text: "first" });
  app.stdin.write("\x1b");
  await Bun.sleep(150);
  expect(model.screens).toHaveLength(1);
  app.unmount();
});

test("your own editor changes the text, and its file does not stay", async () => {
  const seen = join(home, "seen");
  const script = join(home, "editor.sh");
  writeFileSync(script, `#!/bin/sh\necho "$1" > '${seen}'\necho "from outside" > "$1"\n`, { mode: 0o755 });
  process.env.EDITOR = `'${script}'`;
  try {
    const { app, type, shown } = await opened();
    await type("\x05");
    await Bun.sleep(200);
    expect(shown()).toContain("from outside");
    expect(existsSync(readFileSync(seen, "utf8").trim())).toBe(false);
    app.unmount();
  } finally {
    delete process.env.EDITOR;
  }
});

test("Ctrl+C with unsaved text asks first, and leaves when pressed again", async () => {
  const { app, type, shown, model } = await opened(App);
  let left = 0;
  model.onExit = () => void left++;
  await type("mine ", "\x03");
  expect(shown()).toContain("Quit without saving");
  expect(left).toBe(0);
  await type("\x03");
  expect(left).toBe(1);
  app.unmount();
});
