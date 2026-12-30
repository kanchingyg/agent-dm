import { useApp } from "ink";
import { useContext, useEffect, useRef } from "react";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError, describe } from "../api";
import { clean } from "../clean";
import { type Edit, edit, insert, newLine, press, rowOf, rows } from "../edit";
import { type Line, wrap } from "../lines";
import type { Model } from "../model";
import type { Chat, FolderDoc, FolderFile } from "../types";
import { ActiveContext, boxLines, confirm, Form, Lines, List, Screen, useKeys, useLoad, useModel, usePasted, Waiting, Zone, hints } from "../ui/kit";
import { keyAt, reportMouse } from "../mouse";
import { when } from "../time";
import { openImage } from "./image";
import { openReader } from "./room";

const MAX = 80_000;

export function openFolder(model: Model, chat: Chat): void {
  model.push(<Folder chat={chat} />);
}

function Folder({ chat }: { chat: Chat }) {
  const model = useModel();
  const { data, error, reload } = useLoad(() => model.api.folder(chat.id));
  return (
    <Screen title="Folder" keys="↑↓ Enter">
      {({ width, height }) => {
        if (!data) return <Waiting error={error} width={width} />;
        const about = wrap([{ t: `Shared Markdown and photos for you and this chat's agents. A save keeps the version you opened.${data.files.length ? "" : " No files yet."}`, c: model.theme.muted }], width);
        return (
          <>
            <Lines lines={[...about, []]} width={width} />
            <List width={width} height={height - about.length - 1}
              items={[{ id: "new", title: "+ New file" }, ...data.files.map((file) => ({ id: String(file.id), title: file.name, note: `Version ${file.version} · ${file.updated_by}` })),
                ...data.images.map((image) => ({ id: `image-${image.id}`, title: image.name, note: `Photo · ${when(image.added_at)} · ${image.added_by}` }))]}
              onPick={({ id }) => {
                const image = data.images.find((one) => `image-${one.id}` === id);
                if (image) return openImage(model, chat.id, [image], reload);
                const file = data.files.find((one) => String(one.id) === id);
                if (file) openSheet(model, chat, file, reload);
                else model.push(<NewFile chat={chat} reload={reload} />);
              }} />
          </>
        );
      }}
    </Screen>
  );
}

function NewFile({ chat, reload }: { chat: Chat; reload: () => Promise<void> }) {
  const model = useModel();
  return (
    <Screen title="New file">
      {({ width }) => (
        <Form width={width} submit="Create" fields={[{ id: "name", label: "File name", placeholder: "ledger.md", max: 80, hint: "End it with .md" }]}
          onSubmit={({ name }) => {
            if (!name!.trim()) return;
            model.pop();
            openSheet(model, chat, { id: 0, name: name!.trim() }, reload);
          }} />
      )}
    </Screen>
  );
}

/** An open file. It lives outside React, so a screen drawn over it cannot lose the text. */
type Sheet = {
  chat: Chat;
  id: number; // 0 until a new file is saved
  name: string;
  version: number;
  by: string;
  saved: string;
  box: Edit;
  top: number; // where the first row shown starts
  ready: boolean;
  busy: boolean;
  conflict: boolean;
  notice: { text: string; bad: boolean };
  reload: () => Promise<void>;
};

function openSheet(model: Model, chat: Chat, file: Pick<FolderFile, "id" | "name">, reload: () => Promise<void>): void {
  const sheet: Sheet = { chat, id: file.id, name: file.name, version: 0, by: "", saved: "", box: edit(""), top: 0, ready: !file.id, busy: false, conflict: false, notice: { text: "", bad: false }, reload };
  model.push(<Editor sheet={sheet} />);
  if (!file.id) return;
  void work(model, sheet, async () => {
    const doc = await model.api.folderFile(chat.id, file.id);
    take(sheet, doc);
    sheet.box = { text: doc.text, at: 0 };
    sheet.ready = true;
  });
}

function take(sheet: Sheet, { id, name, version, updated_by, text }: FolderDoc): void {
  Object.assign(sheet, { id, name, version, by: updated_by, saved: text, conflict: false });
}

/** One request at a time. What fails is said over the text, which stays. */
async function work(model: Model, sheet: Sheet, run: () => Promise<void>): Promise<void> {
  if (sheet.busy) return;
  sheet.busy = true;
  sheet.notice = { text: "", bad: false };
  model.changed();
  try {
    await run();
  } catch (error) {
    sheet.notice = { text: describe(error), bad: true };
  }
  sheet.busy = false;
  model.changed();
}

const save = (model: Model, sheet: Sheet) =>
  work(model, sheet, async () => {
    const { text } = sheet.box;
    const { api } = model;
    try {
      const doc = sheet.id ? await api.saveFolderFile(sheet.chat.id, sheet.id, text, sheet.version) : await api.createFolderFile(sheet.chat.id, { name: sheet.name, text });
      take(sheet, { ...doc, text }); // what was typed meanwhile stays, and counts as not saved
      sheet.notice = { text: `Saved version ${doc.version}.`, bad: false };
      void sheet.reload();
    } catch (error) {
      // For a new file a 409 means the name is taken, and the server says so.
      if (!sheet.id || !(error instanceof ApiError) || error.status !== 409) throw error;
      sheet.conflict = true;
      sheet.notice = { text: "Someone else saved this file. Your text is still here. Open the saved copy with Ctrl+O before you save again.", bad: true };
    }
  });

/** Shows what someone else saved. Having seen it, Owner may save over it: the history keeps both. */
const openSaved = (model: Model, sheet: Sheet) =>
  work(model, sheet, async () => {
    const doc = await model.api.folderFile(sheet.chat.id, sheet.id);
    take(sheet, doc);
    sheet.notice = { text: `Version ${doc.version} by ${doc.updated_by} is the saved copy. Your text is still here, and Save writes a new version from it. To start from the saved copy, choose it with Ctrl+R.`, bad: false };
    openReader(model, `${doc.name} · version ${doc.version} · ${doc.updated_by}`, async () => doc.text, { name: doc.name });
  });

function openVersion(model: Model, sheet: Sheet, row: FolderFile): void {
  const load = () =>
    work(model, sheet, async () => {
      const old = await model.api.folderFile(sheet.chat.id, sheet.id, row.version);
      sheet.box = { text: old.text, at: 0 };
      sheet.notice = { text: `Showing version ${row.version} by ${row.updated_by}. Save writes a new version from this text.`, bad: false };
    });
  if (sheet.box.text === sheet.saved) void load();
  else confirm(model, `Put version ${row.version} in the box? Your text that is not saved will be lost.`, `Show version ${row.version}`, load);
}

function History({ sheet }: { sheet: Sheet }) {
  const model = useModel();
  const { data, error } = useLoad(() => model.api.folderHistory(sheet.chat.id, sheet.id));
  return (
    <Screen title={`History · ${sheet.name}`} keys="↑↓ Enter">
      {(size) => data ? (
        <List {...size} items={data.map((row) => ({ id: String(row.version), title: `Version ${row.version}`, note: `${row.updated_by} · ${when(row.updated_at)}` }))}
          onPick={({ id }) => {
            model.pop();
            openVersion(model, sheet, data.find((row) => String(row.version) === id)!);
          }} />
      ) : <Waiting error={error} width={size.width} />}
    </Screen>
  );
}

/** Runs a change on the lines around the caret only. Going through all of a long file on every key would be slow. */
export function near(value: Edit, lines: number, run: (part: Edit) => Edit | null): Edit | null {
  const { text, at } = value;
  let from = at;
  let to = at;
  for (let i = 0; i <= lines; i++) {
    if (from > 0) from = from === 1 ? 0 : text.lastIndexOf("\n", from - (i ? 2 : 1)) + 1;
    if (to < text.length) to = (text.indexOf("\n", to + (i ? 1 : 0)) + 1 || text.length + 1) - 1;
  }
  const next = run({ text: text.slice(from, to), at: at - from });
  return next && { text: text.slice(0, from) + next.text + text.slice(to), at: from + next.at };
}

/** The rows shown. `top` moves only when the caret would leave the screen, so the text does not jump. */
export function view(value: Edit, top: number, width: number, height: number, theme: Model["theme"], focused = true): { lines: Line[]; top: number } {
  let shown = { lines: [] as Line[], top };
  near(value, height, (part) => {
    const from = value.at - part.at;
    const list = rows(part.text, width - 1);
    const now = rowOf(list, part.at);
    const first = Math.max(now - height + 1, Math.min(now, Math.max(0, rowOf(list, top - from))));
    const start = list[first]!.from;
    const end = list[Math.min(list.length, first + height) - 1]!.to;
    shown = { top: from + start, lines: boxLines({ text: part.text.slice(start, end), at: part.at - start }, width, height, { focused, theme }) };
    return null;
  });
  return shown;
}

const movePage = (value: Edit, by: number, width: number, height: number) =>
  near(value, height, (part) => {
    const list = rows(part.text, width - 1);
    return { ...part, at: list[Math.max(0, Math.min(list.length - 1, rowOf(list, part.at) + by))]!.from };
  });

/** The text after a visit to $EDITOR, or null when the editor failed. The file is private and does not stay. */
async function editOutside(editor: string, text: string): Promise<string | null> {
  const folder = mkdtempSync(join(tmpdir(), "agentdm-"));
  try {
    const path = join(folder, "text.md");
    writeFileSync(path, text, { mode: 0o600 });
    const reports = (on: boolean) => process.stdout.isTTY && process.stdout.write(`\x1b[?1004${on ? "h" : "l"}`);
    reports(false); // or the editor would get this app's focus reports as typing
    // Through a shell, because the variable may hold options, like "code --wait".
    const windows = process.platform === "win32";
    const command = windows ? ["cmd.exe", "/d", "/s", "/c", `"${editor} "${path}""`] : ["/bin/sh", "-c", `${editor} "$1"`, "sh", path];
    const code = await Bun.spawn(command, { windowsVerbatimArguments: windows, stdin: "inherit", stdout: "inherit", stderr: "inherit", env: { ...process.env, AGENTDM_KEY: undefined } }).exited;
    reports(true);
    if (code) return null;
    const next = clean(readFileSync(path, "utf8"));
    return next === `${text}\n` ? text : next; // most editors add a last line break
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function Editor({ sheet }: { sheet: Sheet }) {
  const model = useModel();
  const { theme } = model;
  const { suspendTerminal } = useApp();
  const editor = process.env.EDITOR;
  const dirty = sheet.box.text !== sheet.saved;
  const size = { width: 80, height: 10 }; // of the box, as last drawn
  const change = (next: Edit | null) => {
    if (!next) return;
    if (next.text.length > MAX && next.text.length > sheet.box.text.length) sheet.notice = { text: `A file holds up to ${MAX} characters.`, bad: true };
    else sheet.box = next;
    model.changed();
  };
  const outside = () =>
    work(model, sheet, async () => {
      let next: string | null = null;
      if (model.prefs.mouse) reportMouse(false);
      try {
        await suspendTerminal(async () => void (next = await editOutside(editor!, sheet.box.text)));
      } finally {
        if (model.prefs.mouse) reportMouse(true);
      }
      if (next === null) sheet.notice = { text: "The editor closed with an error. Your text did not change.", bad: true };
      else if (next !== sheet.box.text) sheet.box = { text: next, at: 0 };
    });
  useKeys((input, key) => {
    const { box } = sheet;
    if (key.ctrl) {
      if (input === "s") return void save(model, sheet);
      if (input === "p") return openReader(model, `Preview · ${sheet.name}`, async () => box.text, { name: sheet.name });
      if (input === "r" && sheet.id) return model.push(<History sheet={sheet} />);
      if (input === "o" && sheet.conflict) return void openSaved(model, sheet);
      if (input === "e" && editor) return void outside();
    }
    if (key.pageUp || key.pageDown) return change(movePage(box, (key.pageUp ? -1 : 1) * (size.height - 1), size.width, size.height));
    if ((key.ctrl || key.meta) && (key.home || key.end)) return change({ ...box, at: key.home ? 0 : box.text.length });
    const enter = key.return || (key.ctrl && input === "j") || input === "\n";
    change(near(box, 2, (part) => (enter ? newLine(part) : press(part, input, key, size.width - 1))));
  }, sheet.ready);
  usePasted((text) => change(insert(sheet.box, text)), sheet.ready);
  const leave = () => {
    if (!dirty) return model.pop();
    confirm(model, `Leave ${sheet.name}? Your text that is not saved will be lost.`, "Leave without saving", () => model.pop());
  };
  // Ctrl+C asks too, over this screen or its preview. Pressed again on the question, it leaves.
  const asked = useRef(false);
  if (useContext(ActiveContext)) asked.current = false;
  useEffect(() => {
    model.asksFirst = () => {
      if (asked.current || sheet.box.text === sheet.saved) return false;
      asked.current = true;
      confirm(model, `Quit? Your text in ${sheet.name} that is not saved will be lost.`, "Quit without saving", () => model.quit());
      return true;
    };
    return () => void (model.asksFirst = null);
  }, []);
  return (
    <Screen title={sheet.id ? sheet.name : `New file · ${sheet.name}`} keys="Ctrl+S save" onEscape={leave} still>
      {({ width, height }) => {
        if (!sheet.ready) return <Waiting error={sheet.notice.text} width={width} />;
        const state = [sheet.id ? `Version ${sheet.version} · ${sheet.by}` : "New", sheet.busy ? "Working…" : dirty ? "Not saved" : ""].filter(Boolean).join(" · ");
        const notice = sheet.notice.text ? wrap([{ t: sheet.notice.text, c: sheet.notice.bad ? theme.err : theme.ok }], width) : [];
        const help = wrap(hints(["Ctrl+P preview", sheet.id && "Ctrl+R history", sheet.conflict && "Ctrl+O saved copy", editor && "Ctrl+E your editor"].filter(Boolean).join(" · "), theme), width);
        size.width = width;
        size.height = Math.max(3, height - 1 - notice.length - help.length);
        const { lines, top } = view(sheet.box, sheet.top, width, size.height, theme);
        sheet.top = top;
        return (
          <>
            <Lines lines={[[{ t: state, c: theme.muted }]]} width={width} />
            <Zone onMouse={({ kind, by }) => kind === "wheel" && change(movePage(sheet.box, by * 3, size.width, size.height))}><Lines lines={lines} width={width} height={size.height} bg={theme.panel} /></Zone>
            <Zone onMouse={({ kind, x, y }) => kind === "down" && model.mouse.press(keyAt(help[y - notice.length], x) ?? "")}><Lines lines={[...notice, ...help]} width={width} /></Zone>
          </>
        );
      }}
    </Screen>
  );
}
