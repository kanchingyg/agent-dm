import { ApiError, describe } from "./api";
import { edit, type Edit } from "./edit";
import type { Line } from "./lines";
import type { Model } from "./model";
import { type Draft, forgetShots, type Shot } from "./store";
import type { Compaction, ContextSize, Emoji, Marks, Message, Note, Page, Section } from "./types";
import type { Action } from "./ui/actions";

const PAGE = 100;
/** Measuring makes the server search its memory, so new messages alone ask for it no more often than this. */
const MEASURE_EVERY = 60_000;
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

/** Where every message sits on the screen, kept from the last drawing so keys can scroll by it. */
export type Layout = { lines: Line[]; starts: { id: number; from: number; to: number; /** Where a summary's line goes, under the message. */ rule: number }[]; height: number };

/** One chat on screen: its messages, live updates, scroll position and draft. `chatId` null is the start screen. */
export class Session {
  messages: Message[] = [];
  marks: Marks = { seen: {}, seen_at: {}, reactions: {}, asks: [], approvals: {}, tasks: [], compactions: [], compacting: null };
  loaded = false;
  noOlder = false;
  /** The first line shown, as a message and a line inside it (-1: the summary under it), so a resize or an older page does not move it. Null follows the newest. */
  top: { id: number; line: number } | null = null;
  /** `top` before each jump to a message, newest last: End returns there first. */
  backs: Session["top"][] = [];
  selected: number | null = null;
  /** Messages shown whole, and open summaries as minus the last message they cover. */
  expanded = new Set<number>();
  sections: Section[] = [];
  /** What a new agent session reads here, as last measured. */
  size: ContextSize | null = null;
  /** A summary that arrived while this chat was open, until Owner writes or looks at it. `before` is the size it had. */
  finished: { compaction: Compaction; before: number | null } | null = null;
  titles: Record<string, string> = {};
  layout: Layout = { lines: [], starts: [], height: 0 };

  box: Edit;
  title: string; // of a chat not started yet
  notes: Note[];
  shots: Shot[];
  reply: Draft["reply"];
  attempt: Draft["attempt"];
  skipped = new Set<string>(); // agents left out of a new chat
  sending = false;
  /** A Yes or No waiting for the same key again. Stays until it is sent, replaced or cleared. */
  approvalArmed: { messageId: number; choice: "y" | "n"; at: number } | null = null;
  /** Inline menu on the selected message. */
  actionMenu: { messageId: number; mode: "main" | "react"; pick: number; extra?: Action[] } | null = null;

  #cursor = 0; // moved only by reads, never by our own sends
  #poll: AbortController | null = null;
  #older: Promise<void> | null = null;
  #titlesAsked = new Set<number>();
  #closed = false;
  #measuredAt = 0;

  constructor(readonly model: Model, readonly chatId: string | null) {
    const draft = model.prefs.drafts[chatId ?? ""];
    this.box = edit(draft?.text ?? "");
    this.title = draft?.title ?? "";
    this.notes = draft?.notes ?? [];
    this.shots = draft?.shots ?? [];
    this.reply = draft?.reply;
    this.attempt = draft?.attempt;
  }

  get chat() {
    return this.model.chats.find((chat) => chat.id === this.chatId);
  }

  message = (id: number): Message | undefined => this.messages.find((message) => message.id === id);

  close(): void {
    this.#closed = true;
    this.pause();
    this.keepDraft();
  }

  pause(): void {
    this.#poll?.abort();
    this.#poll = null;
  }

  get live(): boolean {
    return !!this.#poll;
  }

  /** The open request tells the server Owner is looking at this chat, so it runs only while that is true. */
  async start(): Promise<void> {
    this.pause();
    const id = this.chatId;
    if (!id || this.#closed || !this.model.present || !this.model.onScreen(this)) return;
    const { signal } = (this.#poll = new AbortController());
    let wait = 0;
    while (!signal.aborted) {
      try {
        const page = await this.model.api.messages(id, this.loaded ? { after: this.#cursor, limit: PAGE, wait } : { limit: PAGE }, signal);
        if (signal.aborted) return;
        if (!this.loaded) this.noOlder = page.messages.length < PAGE;
        const opened = this.loaded;
        const fresh = opened && page.messages.some((message) => message.sender !== "Owner");
        this.loaded = true;
        if (page.last_id) this.#cursor = page.last_id;
        const before = page.compactions && opened ? this.marks.compactions : null;
        this.#take(page);
        const summary = !!before && this.#compacted(before);
        if (summary || page.messages.length || !this.size) void this.measure(summary).catch(() => {}); // the meter only stays as it was
        this.model.offline = false;
        this.model.changed();
        if (fresh) void this.model.refresh(); // whoever just read is no longer pinged
        void this.#askTitles();
        wait = page.messages.length < PAGE ? 20 : 0;
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.status === 404) return this.model.gone(id);
        if (error instanceof ApiError && error.status === 401) return this.model.rejected();
        this.model.offline = !(error instanceof ApiError) || error.status === 0;
        if (!this.model.offline) this.model.say(describe(error), true);
        this.model.changed();
        await sleep(3000, signal);
      }
    }
  }

  #take(page: Page): void {
    const known = new Set(this.messages.map((message) => message.id));
    const added = page.messages.filter((message) => !known.has(message.id));
    // Our own send can arrive before an earlier message from someone else: keep id order.
    if (added.length) this.messages = [...this.messages, ...added].sort((a, b) => a.id - b.id);
    if (page.seen) this.marks = { seen: page.seen, seen_at: page.seen_at ?? {}, reactions: page.reactions ?? {}, asks: page.asks ?? [], approvals: page.approvals ?? {}, tasks: page.tasks ?? [], compactions: page.compactions ?? [], compacting: page.compacting ?? null };
  }

  /** Notices that a summary came or was taken back. Returns whether one did. */
  #compacted(before: Compaction[]): boolean {
    const now = this.marks.compactions;
    const fresh = now.filter((c) => !before.some((old) => old.at === c.at && old.from_id === c.from_id));
    if (fresh.length) this.finished = { compaction: fresh.at(-1)!, before: this.finished?.before ?? this.size?.total ?? null };
    else if (this.finished && !now.some((c) => c.at === this.finished!.compaction.at)) this.finished = null;
    return fresh.length > 0 || now.length !== before.length;
  }

  /** Asks how much a new session reads here. `now` skips the wait between two measures. */
  async measure(now = false): Promise<ContextSize | null> {
    if (!this.chatId || (!now && Date.now() - this.#measuredAt < MEASURE_EVERY)) return this.size;
    this.#measuredAt = Date.now();
    this.size = await this.model.api.contextSize(this.chatId);
    this.model.changed();
    return this.size;
  }

  /** Goes to a summary's line in the chat and opens it. */
  showSummary = async (compaction: Compaction): Promise<void> => {
    this.finished = null;
    await this.reveal(compaction.upto_id);
    if (this.selected !== compaction.upto_id) return;
    this.top = { id: compaction.upto_id, line: -1 };
    if (!this.expanded.has(-compaction.upto_id)) await this.toggleCompaction(compaction);
    this.model.changed();
  };

  async older(): Promise<void> {
    const id = this.chatId;
    const first = this.messages[0]?.id;
    if (!id || !first || this.noOlder || !this.loaded) return;
    this.#older ??= (async () => {
      try {
        const page = await this.model.api.messages(id, { before: first, limit: PAGE });
        if (page.messages.length < PAGE) this.noOlder = true;
        this.#take(page);
      } catch (error) {
        this.model.say(describe(error), true);
      } finally {
        this.#older = null;
        this.model.changed();
      }
    })();
    return this.#older;
  }

  /** Shows one message, loading older pages until it is there. */
  async reveal(id: number): Promise<void> {
    const reading = this.loaded; // a chat just opened for this message has nowhere to return to
    for (let tries = 0; !this.loaded && tries < 100 && !this.#closed; tries++) await Bun.sleep(100);
    while (!this.message(id) && !this.noOlder && !this.#closed) {
      const before = this.messages.length;
      await this.older();
      if (this.messages.length === before) break;
    }
    if (!this.message(id) || this.#closed) return;
    this.selected = id;
    if (reading && this.top?.id !== id) this.backs.push(this.top);
    this.top = { id, line: 0 };
    this.model.focus = "thread";
    this.model.changed();
  }

  async #askTitles(): Promise<void> {
    const id = this.chatId;
    const missing = this.messages.filter((m) => m.sender === "Owner" && !(m.id in this.titles) && !this.#titlesAsked.has(m.id));
    if (!id || !missing.length) return;
    for (const message of missing) this.#titlesAsked.add(message.id); // once, so a failing model is not asked in a loop
    try {
      for (let more = true; more && !this.#closed; ) {
        const answer = await this.model.api.titles(id);
        this.titles = answer.titles;
        more = answer.more;
        this.model.changed();
      }
    } catch {
      // the messages' own words stay
    }
  }

  // Scrolling

  /** The first line on screen now. */
  get offset(): number {
    const { lines, starts, height } = this.layout;
    const last = Math.max(0, lines.length - height);
    if (!this.top) return last;
    const start = starts.find((block) => block.id === this.top!.id) ?? starts.find((block) => block.id > this.top!.id);
    if (start && this.top.line < 0) return Math.min(last, Math.max(0, start.rule - 1));
    return start ? Math.min(last, Math.max(0, start.from + Math.min(this.top.line, start.to - start.from - 1))) : last;
  }

  scroll(by: number): void {
    const { lines, starts, height } = this.layout;
    const last = Math.max(0, lines.length - height);
    const target = Math.max(0, Math.min(last, this.offset + by));
    if (target < height && by < 0) void this.older();
    const block = starts.findLast((start) => start.from <= target);
    this.top = target >= last || !block ? null : { id: block.id, line: target - block.from };
    if (target >= last && by > 0) this.backs = [];
    this.model.changed();
  }

  toEnd(): void {
    this.top = this.backs.pop() ?? null;
    this.selected = null;
    this.model.changed();
  }

  /** Moves the selection one message, keeping it on screen. Selecting starts at the last message shown. */
  select(by: -1 | 1): void {
    const { starts, height } = this.layout;
    if (!starts.length) return;
    const offset = this.offset;
    const now = starts.findIndex((block) => block.id === this.selected);
    const next = now < 0 ? starts.findLastIndex((block) => block.from < offset + height) : now + by;
    if (next < 0) return void this.older();
    if (next >= starts.length) return this.scroll(1);
    // A message taller than the screen scrolls before the selection leaves it.
    const current = starts[now];
    if (current && by > 0 && current.to > offset + height) return this.scroll(Math.max(1, height >> 1));
    if (current && by < 0 && current.from < offset) return this.scroll(-Math.max(1, height >> 1));
    const block = starts[next]!;
    this.selected = block.id;
    if (block.from < offset) this.scroll(Math.max(block.from, block.to - height) - offset);
    else if (block.to > offset + height) this.scroll(Math.min(block.from, block.to - height) - offset);
    if (next === 0) void this.older();
    this.model.changed();
  }

  // Draft

  keepDraft(): void {
    const { drafts } = this.model.prefs;
    const key = this.chatId ?? "";
    const title = this.chatId ? "" : this.title;
    if (!this.box.text && !title && !this.notes.length && !this.shots.length && !this.reply) delete drafts[key];
    else drafts[key] = { text: this.box.text, ...(title && { title }), notes: this.notes, shots: this.shots, ...(this.reply && { reply: this.reply }), ...(this.attempt && { attempt: this.attempt }) };
    this.model.keep();
  }

  setBox(box: Edit): void {
    const typed = box.text !== this.box.text;
    this.box = box;
    if (typed) this.keepDraft();
    this.model.changed();
  }

  setReply(message: Message | null): void {
    this.reply = message ? { id: message.id, sender: message.sender, text: message.text.slice(0, 200) } : undefined;
    this.keepDraft();
    this.model.changed();
  }

  async send(): Promise<void> {
    const text = this.box.text;
    if (this.sending || (!text.trim() && !this.shots.length && !this.notes.length)) return;
    this.sending = true;
    this.model.say("");
    let session: Session = this;
    try {
      const images = await Promise.all(this.shots.map(async (shot) => new Uint8Array(await Bun.file(shot.path).arrayBuffer())));
      if (!this.chatId) {
        const participants = this.model.agents().filter((person) => !this.skipped.has(person.name)).map((person) => person.name);
        const title = this.title.trim() || text.trim().split("\n")[0]!.slice(0, 60) || "Image";
        const chat = await this.model.api.createChat(title, participants);
        // The draft moves to the new chat first, so it is still there if the send fails.
        this.model.prefs.drafts[chat.id] = { text, notes: this.notes, shots: this.shots };
        this.box = edit("");
        this.title = "";
        this.notes = [];
        this.shots = [];
        this.model.chats = [chat, ...this.model.chats];
        // Owner may have moved to another open chat meanwhile, and `open` replaces the active one.
        this.model.active = Math.max(0, this.model.panes.indexOf(this));
        session = this.model.open(chat.id);
        session.sending = true;
      }
      const sent = { box: session.box, notes: session.notes, shots: session.shots, reply: session.reply };
      const of = JSON.stringify([text, sent.reply?.id, sent.shots.map((shot) => shot.path), sent.notes]);
      if (session.attempt?.of !== of) session.attempt = { id: crypto.randomUUID(), of };
      session.keepDraft(); // so Enter after a restart is still the same send
      this.model.keepNow();
      const message = await this.model.api.send(session.chatId!, { text, reply: sent.reply?.id, images, files: sent.notes, client: session.attempt.id });
      session.attempt = undefined;
      // What was typed or attached while this was on its way stays.
      if (session.box.text === sent.box.text) session.box = edit("");
      session.notes = session.notes.filter((note) => !sent.notes.includes(note));
      session.shots = session.shots.filter((shot) => !sent.shots.includes(shot));
      forgetShots(sent.shots);
      if (session.reply === sent.reply) session.reply = undefined;
      session.keepDraft();
      session.#take({ messages: [message] });
      session.top = null;
      session.finished = null;
      void this.model.refresh();
    } catch (error) {
      // Not sent again by itself. Enter repeats the same client_id, so one that did arrive is not posted twice.
      this.model.say(`${describe(error)} Your message is still here. Press Enter to try again.`, true);
    } finally {
      this.sending = false;
      session.sending = false;
      this.model.changed();
    }
  }

  // Actions on messages

  async #act(run: () => Promise<unknown>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.model.say(describe(error), true);
    }
    if (!this.#closed) void this.start(); // shows the result, also when it was given on another device
  }

  react = (id: number, emoji: Emoji): Promise<void> => {
    const mine = this.marks.reactions[id]?.[emoji]?.includes("Owner");
    return this.#act(() => this.model.api.react(this.chatId!, id, mine ? null : emoji));
  };

  answer = (id: number, yes: boolean): Promise<void> =>
    this.#act(async () => {
      await this.model.api.answer(this.chatId!, id, yes);
      this.approvalArmed = null;
      this.model.say(yes ? "Yes sent." : "No sent.");
    });
  /** Posts a closed card again as a new one, and goes to it. */
  resend = async (id: number): Promise<void> => {
    let sent: Message | undefined;
    await this.#act(async () => {
      sent = await this.model.api.resend(this.chatId!, id);
      this.#take({ messages: [sent] });
    });
    if (sent) await this.reveal(sent.id);
  };
  /** Opens or closes a summary in the chat. */
  toggleCompaction = async ({ upto_id }: Compaction): Promise<void> => {
    if (!this.expanded.delete(-upto_id)) {
      try {
        this.sections = (await this.model.api.memory(this.chatId!)).summary?.sections ?? [];
        this.expanded.add(-upto_id);
      } catch (error) {
        return this.model.say(describe(error), true);
      }
    }
    this.model.changed();
  };
  compact = async (note: string, agent?: string): Promise<void> => {
    const day = new Date();
    day.setHours(0, 0, 0, 0); // today's are summarised only when nothing older is left
    const who = await this.model.api.compact(this.chatId!, { note, agent, since: day.toISOString() });
    this.model.say(who ? `${who} is on it. The summary will show in the chat.` : "No agent could be woken now, so the next one that answers will do it.");
    if (!this.#closed) void this.start();
  };
  undoCompact = (from: number): Promise<void> => this.#act(() => this.model.api.undoCompact(this.chatId!, from));
  changeTask = (task: number, action: "retry" | "stop"): Promise<void> => this.#act(() => this.model.api.changeTask(this.chatId!, task, action));
  askAgain = (name: string): Promise<void> =>
    this.#act(async () => {
      const delivered = await this.model.api.nudge(this.chatId!, name);
      this.model.say(delivered ? `Asked ${name} again.` : `${name} could not be woken. Check its pings under People.`, !delivered);
    });
}
