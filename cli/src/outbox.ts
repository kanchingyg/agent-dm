import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Api } from "./api";
import { describe } from "./api";
import { home, loadPrefs, savePrefs, shotsDir, type Draft, type Prefs, type Shot, forgetShots } from "./store";
import type { Note } from "./types";

export type OutboxItem = { chatId: string; text: string; reply?: number; notes: Note[]; shots: Shot[]; at: number };

const file = () => join(home(), "outbox.json");

export function loadOutbox(): OutboxItem[] {
  try {
    const rows = JSON.parse(readFileSync(file(), "utf8")) as OutboxItem[];
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function saveOutbox(items: OutboxItem[]): void {
  try {
    writeFileSync(file(), JSON.stringify(items), { mode: 0o600 });
  } catch (error) {
    console.error(`agentdm: could not save outbox: ${describe(error)}`);
  }
}

export function queueOutbox(item: Omit<OutboxItem, "at">): void {
  saveOutbox([...loadOutbox(), { ...item, at: Date.now() }]);
}

/** Sends anything that stayed queued after a failed send. */
export async function syncOutbox(api: Api, prefs: Prefs = loadPrefs()): Promise<void> {
  const items = loadOutbox();
  if (!items.length) return;
  const left: OutboxItem[] = [];
  for (const item of items) {
    try {
      const images = await Promise.all(item.shots.map(async (shot) => new Uint8Array(await Bun.file(shot.path).arrayBuffer())));
      await api.send(item.chatId, { text: item.text, reply: item.reply, images, files: item.notes });
      forgetShots(item.shots);
    } catch (error) {
      console.error(`agentdm: outbox send failed: ${describe(error)}`);
      left.push(item);
    }
  }
  saveOutbox(left);
  if (left.length !== items.length) savePrefs(prefs);
}

/** After a failed send, keep the draft in the outbox so the next start can retry. */
export function stashFailedSend(chatId: string, draft: Draft): void {
  const notes = draft.notes ?? [];
  const shots = draft.shots ?? [];
  if (!draft.text.trim() && !notes.length && !shots.length) return;
  queueOutbox({ chatId, text: draft.text, notes, shots, reply: draft.reply?.id });
}

export const ensureDraftDirs = (): void => {
  try {
    mkdirSync(shotsDir(), { recursive: true });
  } catch {
    // best effort
  }
};