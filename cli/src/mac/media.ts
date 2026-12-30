import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, Notice } from "../api";
import { clean } from "../clean";
import { decodeJpeg, decodePng, encodeSmall, type Raster } from "../draw";
import type { Model } from "../model";
import type { Session } from "../session";
import { forgetShots, type Shot, shotsDir, writePrivate } from "../store";
import { CLIPBOARD as WINDOWS_CLIPBOARD, powershell, SHRINK, windows } from "./windows";

const SHOTS_MAX = 3;
const NOTES_MAX = 3;
const NOTE_CHARS_MAX = 80_000;
const IMAGE = /\.(png|jpe?g|gif|webp|hei[cf]|avif|tiff?|bmp)$/i;
const MARKDOWN = /\.(md|markdown)$/i;
export const mac = process.platform === "darwin";

let folder = "";
/** A folder only this user can read, gone when the app ends, also when its window is closed. */
export function tempDir(): string {
  if (!folder) {
    process.once("exit", () => rmSync(folder, { recursive: true, force: true }));
    process.once("SIGHUP", () => process.exit(129));
    process.once("SIGTERM", () => process.exit(143));
  }
  if (!folder || !existsSync(folder)) folder = mkdtempSync(join(tmpdir(), "agentdm-"));
  return folder;
}

const isFile = (path: string) => isAbsolute(path) && !!statSync(path, { throwIfNoEntry: false })?.isFile();
function toPath(text: string): string {
  if (text.startsWith("file://")) return fileURLToPath(text);
  return text.replace(/^~(?=\/)/, homedir());
}

/** On Windows a backslash is part of the name, and a name with spaces comes in double quotes. */
export function windowsPaths(pasted: string, exists = isFile): string[] | null {
  if (!/^"?[A-Za-z]:\\/.test(pasted) || pasted.length > 20_000) return null;
  if (exists(pasted)) return [pasted];
  const paths = Array.from(pasted.matchAll(/"([^"]*)"|[^\s"]+/g), ([all, quoted]) => quoted ?? all);
  return paths.every((path) => exists(path)) ? paths : null;
}

/** The files a paste names, when it is nothing else. A file dragged onto Terminal arrives as such a paste. */
export function pathsIn(text: string): string[] | null {
  const pasted = text.trim();
  if (windows) return windowsPaths(pasted);
  if (!/^(['"]?[/~]|['"]?file:\/\/|\\~)/.test(pasted) || pasted.length > 20_000) return null;
  try {
    // Finder's "Copy as Pathname" escapes nothing and gives one path per line.
    const plain = pasted.split("\n").map((line) => toPath(line.trim()));
    if (plain.every(isFile)) return plain;
    // Not \s: the space before PM in a Mac screenshot's name is a special one, and part of the name.
    const word = /(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^ \t\n'"\\])+/g;
    if (pasted.replace(word, "").trim()) return null; // an open quote
    const paths = pasted.match(word)!.map((one) =>
      toPath(one.replace(/'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g, (_, single, double, escaped) => single ?? double?.replace(/\\(["\\$`])/g, "$1") ?? escaped)));
    return paths.every(isFile) ? paths : null;
  } catch {
    return null; // a name the system cannot hold, or a broken file:// link
  }
}

async function run(command: string[] | ReturnType<typeof powershell>): Promise<string> {
  const child = Bun.spawn({ ...(Array.isArray(command) ? { cmd: command } : command), stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 60_000 });
  const out = await new Response(child.stdout).text();
  await child.exited;
  return out;
}

const SRGB = "/System/Library/ColorSync/Profiles/sRGB Profile.icc";

/** Any image as pixels, at most 1568 on its longest edge. */
async function read(path: string): Promise<Raster> {
  // Photos go through JPEG, which keeps the camera's "turned" tag. The rest go through PNG, which keeps transparency.
  const photo = !windows && /\.(jpe?g|hei[cf])$/i.test(path);
  const out = join(tempDir(), `${randomUUID()}.${photo ? "jpg" : "png"}`);
  try {
    if (mac) {
      const sizes = (await run(["/usr/bin/sips", "-g", "pixelWidth", "-g", "pixelHeight", path])).matchAll(/pixel(?:Width|Height): (\d+)/g);
      const large = Math.max(0, ...Array.from(sizes, (found) => Number(found[1]))) > 1568; // sips would also enlarge
      const base = [...(large ? ["-Z", "1568"] : []), "-s", "format", ...(photo ? ["jpeg", "-s", "formatOptions", "best"] : ["png"]), path, "--out", out];
      await run(["/usr/bin/sips", "-m", SRGB, ...base]);
      if (!existsSync(out)) await run(["/usr/bin/sips", ...base]);
    } else if (windows) await run(powershell(SHRINK, { AGENTDM_IN: path, AGENTDM_OUT: out }));
    else await run(["convert", `${path}[0]`, "-resize", "1568x1568>", ...(photo ? ["-quality", "95", out] : [`PNG32:${out}`])]);
    const bytes = await Bun.file(out).bytes();
    return photo ? decodeJpeg(bytes) : decodePng(bytes);
  } finally {
    rmSync(out, { force: true });
  }
}

/** A JPEG for a draft, under a name that says nothing. */
export function keepShot(bytes: Uint8Array): string {
  const path = join(shotsDir(), `${randomUUID()}.jpg`);
  mkdirSync(shotsDir(), { recursive: true, mode: 0o700 });
  writePrivate(path, bytes);
  return path;
}

/** Adds images and Markdown files to the message, with the web app's limits. */
export async function attach(session: Session, paths: string[]): Promise<void> {
  const { model } = session;
  const name = (path: string) => clean(basename(path));
  let problem = "";
  const markdown = paths.filter((path) => MARKDOWN.test(path));
  const images = paths.filter((path) => IMAGE.test(path));
  if (!markdown.length && !images.length) problem = "Only images and Markdown files can be added.";
  // The chat may be left and opened again while files are read: they belong to its box on screen.
  const target = () => (model.panes.includes(session) ? session : model.panes.find((pane) => pane.chatId === session.chatId));
  const left = (path: string) => `The chat was closed, so ${name(path)} was not added.`;
  if (images.length) model.say("Adding…");

  if (markdown.length > NOTES_MAX - session.notes.length) problem = `Up to ${NOTES_MAX} Markdown files per message.`;
  for (const path of markdown.slice(0, Math.max(0, NOTES_MAX - session.notes.length))) {
    try {
      const file = Bun.file(path);
      const text = file.size > NOTE_CHARS_MAX * 4 ? null : await file.text();
      const pane = target();
      if (text === null || text.length > NOTE_CHARS_MAX) problem = `${name(path)} is too long.`;
      else if (!pane) problem = left(path);
      else if (pane.notes.length < NOTES_MAX) {
        pane.notes = [...pane.notes, { name: name(path), text }];
        pane.keepDraft();
      }
    } catch {
      problem = `Could not read ${name(path)}.`;
    }
  }

  if (images.length > SHOTS_MAX - session.shots.length) problem = `Up to ${SHOTS_MAX} images per message.`;
  for (const path of images.slice(0, Math.max(0, SHOTS_MAX - session.shots.length))) {
    try {
      const small = encodeSmall(await read(path), [[1568, 0.82], [1568, 0.65], [1200, 0.6], [900, 0.5]]);
      const pane = target();
      if (!pane) problem = left(path);
      else if (pane.shots.length < SHOTS_MAX) {
        pane.shots = [...pane.shots, { name: name(path), path: keepShot(small) }];
        pane.keepDraft();
        model.changed();
      }
    } catch {
      problem = `Could not read ${name(path)}.`;
    }
  }
  model.say(problem, !!problem);
}

export function removeShot(session: Session, shot: Shot): void {
  session.shots = session.shots.filter((one) => one !== shot);
  forgetShots([shot]);
  session.keepDraft();
  session.model.changed();
}

// Prints the path of a file copied in Finder, or writes the copied image and prints where.
const CLIPBOARD = `ObjC.import("AppKit");
function run(argv) {
  const board = $.NSPasteboard.generalPasteboard;
  const link = board.stringForType("public.file-url");
  if (!link.isNil()) return ObjC.unwrap($.NSURL.URLWithString(link).path);
  for (const [type, path] of [["public.png", argv[0]], ["public.tiff", argv[1]]]) {
    const data = board.dataForType(type);
    if (!data.isNil() && data.writeToFileAtomically(path, true)) return path;
  }
  return "";
}`;

/** An image copied on a Mac or on Windows becomes an attachment. */
export async function pasteImage(session: Session): Promise<void> {
  const files = ["png", "tiff"].map((type) => join(tempDir(), `${randomUUID().slice(0, 8)}.${type}`));
  try {
    const path = mac ? (await run(["/usr/bin/osascript", "-l", "JavaScript", "-e", CLIPBOARD, ...files])).replace(/\n$/, "") : windows ? await run(powershell(WINDOWS_CLIPBOARD, { AGENTDM_OUT: files[0]! })) : "";
    if (isFile(path)) await attach(session, [path]);
    else session.model.say("There is no image on the clipboard.", true);
  } catch (error) {
    session.model.say(describe(error), true);
  } finally {
    for (const file of files) rmSync(file, { force: true });
  }
}

function imageExt(name: string, mime: string): string {
  const fromName = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (/^(png|jpe?g|webp)$/.test(fromName)) return fromName === "jpeg" ? "jpg" : fromName;
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  return "jpg";
}

/** A sent image as a file, downloaded once. */
export async function imageFile(model: Model, chatId: string, image: number | { id: number; name: string; mime: string }): Promise<string> {
  const imageId = typeof image === "number" ? image : image.id;
  const ext = typeof image === "number" ? "jpg" : imageExt(image.name, image.mime);
  const path = join(tempDir(), `${chatId.replace(/[^\w-]/g, "")}-${imageId}.${ext}`);
  if (!existsSync(path)) {
    const bytes = await model.api.image(chatId, imageId);
    const ok =
      (ext === "jpg" && bytes[0] === 0xff && bytes[1] === 0xd8) ||
      (ext === "png" && bytes[0] === 0x89 && bytes[1] === 0x50) ||
      (ext === "webp" && bytes[0] === 0x52 && bytes[1] === 0x49);
    if (!ok) throw new Notice("Could not open that image.");
    writeFileSync(path, bytes, { mode: 0o600 });
  }
  return path;
}
