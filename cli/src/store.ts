import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Note } from "./types";

export type SavedMark = { n: number; x: number; y: number; x2?: number; y2?: number; note: string };
/** Images waiting to be sent, as files in the drafts folder. `base` is the image before any mark. */
export type Shot = { name: string; path: string; base?: string; marks?: SavedMark[]; lines?: string };
export type Draft = { text: string; title?: string; notes?: Note[]; shots?: Shot[]; reply?: { id: number; sender: string; text: string } };
export type Prefs = {
  url?: string;
  theme?: "dark" | "light";
  enterSends: boolean;
  alerts: boolean;
  sidebar: boolean;
  /** Animations, and clicking. */
  motion: boolean;
  mouse: boolean;
  place?: string;
  side?: string;
  drafts: Record<string, Draft>;
};

export const home = (): string => process.env.AGENTDM_HOME ?? join(homedir(), ".config", "agentdm");
const file = () => join(home(), "state.json");
const DEFAULTS: Prefs = { enterSends: true, alerts: false, sidebar: true, motion: true, mouse: true, drafts: {} };

/** Only this user can read what lands here. */
export function writePrivate(path: string, data: string | Uint8Array): void {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, data, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
}

/** The preferences and drafts kept on this computer. Never the key: see keychain.ts. */
export function loadPrefs(): Prefs {
  try {
    const saved = JSON.parse(readFileSync(file(), "utf8")) as Partial<Prefs>;
    return { ...DEFAULTS, ...saved, drafts: { ...saved.drafts } };
  } catch {
    return { ...DEFAULTS, drafts: {} };
  }
}

export const savePrefs = (prefs: Prefs): void => writePrivate(file(), JSON.stringify(prefs));

/** Logging out leaves nothing of the chats behind. */
export function forgetPrefs(): void {
  const { url, theme, enterSends, alerts, sidebar, motion, mouse } = loadPrefs();
  if (existsSync(shotsDir())) rmSync(shotsDir(), { recursive: true, force: true });
  if (existsSync(file())) savePrefs({ url, theme, enterSends, alerts, sidebar, motion, mouse, drafts: {} });
}

export const shotsDir = (): string => join(home(), "drafts");

/** Deletes the files of images that were sent or taken off. */
export function forgetShots(shots: Shot[]): void {
  for (const { path, base } of shots) for (const one of [path, base]) if (one) rmSync(one, { force: true });
}
