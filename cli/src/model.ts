import type { ReactNode } from "react";
import { Api, ApiError, describe } from "./api";
import { notify } from "./mac/system";
import { Mouse } from "./mouse";
import { Session } from "./session";
import { forgetShots, MOST_PANES, type Prefs, mergePrefs } from "./store";
import { defaultMode, faceOf, type Theme, THEMES } from "./theme";
import type { Chat, Person } from "./types";

/** `turns` is the panel of Owner's own messages: it shows only while it has the keys. */
export type Focus = "chats" | "thread" | "box" | "turns";
/** Without focus reports from the terminal, this long without a key counts as gone. */
const GONE_AFTER = 120_000;

/** The whole app without its screen. Components read it and call it; `changed` draws again. */
export class Model {
  chats: Chat[] = [];
  people = new Map<string, Person>();
  /** The open chats, in the order of their numbers. Those that do not fit side by side wait behind. */
  panes: Session[];
  active = 0;
  /** Which of them are drawn, set as they are. */
  #view = { from: 0, count: MOST_PANES };
  focus: Focus = "box";
  /** Whether the window has room for that panel, set as it is drawn. */
  turnsFit = false;
  /** Screens over the chat, the last on top. Only the top one gets keys. */
  screens: ReactNode[] = [];
  status: { text: string; bad: boolean } = { text: "", bad: false };
  offline = false;
  readonly mouse = new Mouse(() => this.keyPressed());
  version = 0;
  /** Set by a screen with unsaved text: true when it asked instead of letting Ctrl+C leave. */
  asksFirst: (() => boolean) | null = null;
  onExit: (message?: string) => void = () => {};

  #listeners = new Set<() => void>();
  #saving: ReturnType<typeof setTimeout> | null = null;
  #timers: ReturnType<typeof setInterval>[] = [];
  #statusTimer: ReturnType<typeof setTimeout> | null = null;
  #focused = true;
  #reportsFocus = false;
  #lastKey = Date.now();
  #newest: Map<string, number> | null = null;
  /** What this window last read or saved, to save only what it changed. */
  #saved: Prefs;

  constructor(readonly api: Api, readonly prefs: Prefs, saved = prefs) {
    this.#saved = structuredClone(saved);
    const open = new Set([prefs.place ?? null, ...[prefs.side ?? []].flat()]);
    this.panes = [...open].slice(0, MOST_PANES).map((id) => new Session(this, id));
  }

  // Drawing

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
  changed = (): void => {
    this.version++;
    for (const listener of this.#listeners) listener();
  };
  say(text: string, bad = false): void {
    if (this.#statusTimer) clearTimeout(this.#statusTimer);
    this.status = { text, bad };
    if (text) this.#statusTimer = setTimeout(() => this.say(""), bad ? 12_000 : 5_000);
    this.changed();
  }

  get mode(): "dark" | "light" {
    return this.prefs.theme ?? defaultMode();
  }
  get theme(): Theme {
    return THEMES[this.mode];
  }
  face = (name: string) => faceOf(name, this.people.get(name)?.label, this.mode);
  agents = (): Person[] => [...this.people.values()].filter((person) => person.kind === "agent" && !person.seat);

  /** Saves soon, so typing does not write a file per key. */
  keep(): void {
    this.#saving ??= setTimeout(() => this.keepNow(), 400);
  }
  keepNow(): void {
    if (this.#saving) clearTimeout(this.#saving);
    this.#saving = null;
    mergePrefs(this.prefs, this.#saved);
    this.#saved = structuredClone(this.prefs);
  }
  set(change: Partial<Prefs>): void {
    Object.assign(this.prefs, change);
    this.keepNow();
    this.changed();
  }

  // Life

  async start(): Promise<void> {
    await this.refresh();
    for (const pane of this.panes) void pane.start();
    this.#timers = [setInterval(() => void this.refresh(), 60_000), setInterval(() => void this.#tick(), 15_000)];
  }
  stop(): void {
    for (const timer of this.#timers) clearInterval(timer);
    if (this.#statusTimer) clearTimeout(this.#statusTimer);
    for (const pane of this.panes) pane.close();
    this.keepNow();
  }
  quit(message?: string): void {
    this.stop();
    this.onExit(message);
  }
  rejected(): void {
    this.quit("Your key was rejected. Run: agentdm login");
  }

  // Presence: an open terminal nobody looks at must not hold back the phone's notifications.

  get present(): boolean {
    return this.#reportsFocus ? this.#focused : Date.now() - this.#lastKey < GONE_AFTER;
  }
  /** Animations rest when nobody is looking, so an open window costs nothing. */
  lively(within = 90_000): boolean {
    return this.prefs.motion && this.present && Date.now() - this.#lastKey < within;
  }
  focusChanged(focused: boolean): void {
    this.#reportsFocus = true;
    this.#setPresence(() => (this.#focused = focused));
  }
  keyPressed(): void {
    this.#setPresence(() => (this.#lastKey = Date.now()));
  }
  #setPresence(change: () => void): void {
    const before = this.present;
    change();
    // A key after a long pause: `present` was already false before it.
    if (before === this.present) return;
    if (this.present) {
      void this.refresh();
      for (const pane of this.panes) void pane.start();
    } else for (const pane of this.panes) pane.pause();
  }
  async #tick(): Promise<void> {
    if (this.present) return;
    for (const pane of this.panes) pane.pause();
    if (this.prefs.alerts) await this.refresh();
  }

  async refresh(): Promise<void> {
    try {
      const [chats, people] = await Promise.all([this.api.chats(), this.api.people()]);
      await this.#alert(chats);
      this.chats = chats;
      this.people = new Map(people.map((person) => [person.name, person]));
      this.offline = false;
      this.changed();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return this.rejected();
      this.offline = !(error instanceof ApiError) || error.status === 0;
      if (!this.offline) this.say(describe(error), true);
      this.changed();
    }
  }
  /** A notice on this Mac when someone else writes and nobody is looking. It carries no message text. */
  async #alert(chats: Chat[]): Promise<void> {
    const before = this.#newest;
    this.#newest = new Map(chats.map((chat) => [chat.id, chat.last_message_id]));
    if (!before || !this.prefs.alerts || this.present) return;
    for (const chat of chats) {
      if (chat.archived || chat.last_message_id <= (before.get(chat.id) ?? 0)) continue;
      const page = await this.api.messages(chat.id, { limit: 1 });
      const sender = page.messages.at(-1)?.sender;
      if (sender && sender !== "Owner") notify(chat.title, `${sender} wrote`);
    }
  }

  // Chats on screen

  get session(): Session {
    return this.panes[this.active]!;
  }
  /** Coming back to a chat with a Yes or No half given goes back to its card, never to the box, where the key is text. */
  #backToCard(): void {
    const { session } = this;
    if (!session.approvalArmed) return;
    session.approvalArmed = { ...session.approvalArmed, at: Date.now() };
    session.selected = session.approvalArmed.messageId;
    this.focus = "thread";
  }
  open(chatId: string | null): Session {
    for (const pane of this.panes) pane.actionMenu = null;
    const shown = this.panes.findIndex((pane) => pane.chatId === chatId);
    this.focus = "box";
    if (shown >= 0) {
      this.active = shown;
      this.#backToCard();
    }
    else {
      this.session.close();
      this.panes[this.active] = new Session(this, chatId);
      void this.session.start();
    }
    this.#rememberPlace();
    return this.session;
  }
  async goTo(chatId: string, message: number): Promise<void> {
    await this.open(chatId).reveal(message);
  }
  onScreen(pane: Session): boolean {
    const at = this.panes.indexOf(pane);
    return at >= this.#view.from && at < this.#view.from + this.#view.count;
  }
  /** Only the chats drawn are read, so one behind them still notifies the phone. */
  show(from: number, count: number): void {
    this.#view = { from, count };
    for (const pane of this.panes) {
      if (!this.onScreen(pane)) pane.pause();
      else if (!pane.live) void pane.start();
    }
  }
  /** Opens a chat beside those already open. */
  openSide(chatId: string): void {
    for (const pane of this.panes) pane.actionMenu = null;
    if (this.panes.some((pane) => pane.chatId === chatId)) return void this.open(chatId);
    if (this.panes.length === MOST_PANES) return this.say(`${MOST_PANES} chats are open, the most there can be. /close-side closes the one you are in.`, true);
    this.panes = [...this.panes, new Session(this, chatId)];
    this.active = this.panes.length - 1;
    this.focus = "box";
    void this.session.start();
    this.#rememberPlace();
  }
  closePane(at = this.active): void {
    if (this.panes.length < 2) return;
    this.panes[at]!.close();
    this.panes = this.panes.filter((_, i) => i !== at);
    if (this.active > at || this.active === this.panes.length) this.active--;
    this.#rememberPlace();
  }
  switchPane(): void {
    this.active = (this.active + 1) % this.panes.length;
    this.#backToCard();
    this.changed();
  }
  #rememberPlace(): void {
    this.prefs.place = this.panes[0]!.chatId ?? undefined;
    this.prefs.side = this.panes.slice(1).flatMap((pane) => pane.chatId ?? []);
    this.keep();
    this.changed();
  }
  gone(chatId: string): void {
    forgetShots(this.prefs.drafts[chatId]?.shots ?? []);
    const at = this.panes.findIndex((pane) => pane.chatId === chatId);
    if (at >= 0 && this.panes.length > 1) this.closePane(at);
    else if (at === 0) {
      this.panes[0]!.box = { text: "", at: 0 };
      this.panes[0]!.notes = this.panes[0]!.shots = [];
      this.panes[0]!.reply = undefined;
      this.open(null);
    }
    delete this.prefs.drafts[chatId]; // last, because closing the pane saved it again
    this.keep();
  }

  /** Runs a change on one or more chats, then shows the new list. */
  async change(ids: string[], run: (id: string) => Promise<unknown>, deleted = false): Promise<void> {
    try {
      for (const id of ids) {
        await run(id);
        if (deleted) this.gone(id);
      }
    } catch (error) {
      this.say(describe(error), true);
    }
    await this.refresh();
  }

  // Screens

  push(screen: ReactNode): void {
    this.mouse.hold();
    this.screens = [...this.screens, screen];
    this.changed();
  }
  pop(): void {
    this.mouse.hold();
    this.screens = this.screens.slice(0, -1);
    this.changed();
  }
  replace(screen: ReactNode): void {
    this.mouse.hold();
    this.screens = [...this.screens.slice(0, -1), screen];
    this.changed();
  }
}
