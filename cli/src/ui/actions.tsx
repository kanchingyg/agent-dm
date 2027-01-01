import { unlabeled } from "../clean";
import { copy, openLink } from "../mac/system";
import type { Press } from "../edit";
import { fit, type Line } from "../lines";
import { openImage } from "../screens/image";
import { openFile, openReader } from "../screens/room";
import type { Session } from "../session";
import { type Compaction, type Emoji, type Message, REACTIONS } from "../types";
import { confirm } from "./kit";
import { approvalOf, canResend, canRetry, cardState, compactionAt, footers, isLong, taskOf } from "./message";

export type Action = { id: string; title: string; run: () => unknown };
const LINK = /https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}]/g;

function attachments(session: Session, message: Message): Action[] {
  const { model } = session;
  const task = taskOf(session, message.id);
  const sessions = [...(task?.steps ?? []).map((step) => step.session_url), ...session.marks.asks.filter((ask) => ask.message_id === message.id).map((ask) => ask.session_url)].filter((url): url is string => !!url);
  return [
    ...(message.images?.length ? [{ id: "images", title: message.images.length > 1 ? `Open ${message.images.length} images` : `Open ${message.images[0]!.name}`, run: () => openImage(model, session.chatId!, message.images!) }] : []),
    ...(message.files ?? []).map((file) => ({ id: `file${file.id}`, title: `Open ${file.name}`, run: () => openFile(model, session.chatId!, file) })),
    ...[...new Set(sessions)].map((url) => ({ id: url, title: "Open session", run: () => openLink(url) })),
    ...[...new Set(message.text.match(LINK) ?? [])].map((url) => ({ id: url, title: `Open ${url}`, run: () => openLink(url) })),
    ...(task?.steps ?? []).filter((step) => step.failures).map((step) => ({ id: `failed${step.n}`, title: `Why step ${step.n} failed`, run: () => openReader(model, `Step ${step.n}`, async () => `**${step.title}**\n\n${step.failures!.map((f) => `- ${f.by}${f.after_lesson ? `, after lesson #${f.after_lesson}` : ""}: ${f.reason}`).join("\n")}`) })),
    ...(task?.steps ?? []).filter((step) => step.result).map((step) => ({ id: `result${step.n}`, title: `Result of step ${step.n}`, run: () => openReader(model, `Step ${step.n}`, async () => `**${step.title}**\n\nDone when: ${step.done_when}\n\n${step.result}`) })),
  ];
}

export const closeMenu = (session: Session): void => {
  if (!session.actionMenu) return;
  session.actionMenu = null;
  session.model.changed();
};

export const openActionMenu = (session: Session, messageId: number): void => {
  session.actionMenu = { messageId, mode: "main", pick: 0 };
  session.model.changed();
};

export const openReactMenu = (session: Session, messageId: number): void => {
  session.approvalArmed = null;
  session.actionMenu = { messageId, mode: "react", pick: 0 };
  session.model.changed();
};

export const openAttachmentMenu = (session: Session, messageId: number, extra: Action[]): void => {
  session.actionMenu = { messageId, mode: "main", pick: 0, extra };
  session.model.changed();
};

export const menuActions = (session: Session): Action[] => {
  if (!session.actionMenu) return [];
  const message = session.message(session.actionMenu.messageId);
  if (!message) return [];
  if (session.actionMenu.extra) return session.actionMenu.extra;
  return session.actionMenu.mode === "react" ? reactActions(session, message) : messageActions(session, message);
};

const reply = (session: Session, message: Message) => {
  session.approvalArmed = null;
  session.setReply(message);
  session.model.focus = "box";
  session.model.changed();
};
const copyText = (session: Session, message: Message) => {
  copy(unlabeled(message));
  session.model.say("Copied.");
};
const stalled = (session: Session, id: number) => (footers(session).get(id)?.asks ?? []).filter((ask) => ask.state === "stalled");

function toggleLong(session: Session, id: number): void {
  if (!session.expanded.delete(id)) session.expanded.add(id);
  session.model.changed();
}

export function undoCompaction(session: Session, { from_id, upto_id }: Compaction): void {
  const later = session.marks.compactions.filter((c) => c.from_id > from_id).length;
  confirm(session.model, `Undo the summary of messages ${from_id} to ${upto_id}${later ? ` and the ${later} after it` : ""}? Your messages stay. Agents read them in full until the next summary.`, "Yes, undo it", () => session.undoCompact(from_id));
}

export function approvalArmed(session: Session, messageId: number, choice: "y" | "n"): boolean {
  const armed = session.approvalArmed;
  return !!armed && armed.messageId === messageId && armed.choice === choice && Date.now() - armed.at < 6_000;
}

/** Yes or No counts once and cannot be taken back, so the same key must come twice in a row. */
function tryApproval(session: Session, message: Message, input: "y" | "n"): void {
  const card = approvalOf(session, message);
  const task = taskOf(session, message.id);
  if (!card || cardState(card, task) !== "open") return;
  if (approvalArmed(session, message.id, input)) {
    void session.answer(message.id, input === "y");
    return;
  }
  session.approvalArmed = { messageId: message.id, choice: input, at: Date.now() };
  session.model.say(`${input === "y" ? "Yes" : "No"} to "${card.action}"? Click it or press ${input} again.`);
}

export function messageActions(session: Session, message: Message): Action[] {
  const { model } = session;
  const task = taskOf(session, message.id);
  const approval = approvalOf(session, message);
  const compaction = compactionAt(session, message.id);
  const attach = attachments(session, message);
  return [
    { id: "reply", title: "Reply", run: () => reply(session, message) },
    { id: "react", title: "React", run: () => openReactMenu(session, message.id) },
    ...(message.text ? [{ id: "copy", title: "Copy", run: () => copyText(session, message) }] : []),
    ...(isLong(message.text) ? [{ id: "long", title: session.expanded.has(message.id) ? "Show less" : "Show more", run: () => toggleLong(session, message.id) }] : []),
    ...(message.text ? [{ id: "read", title: "Open in the reader", run: () => openReader(model, message.sender === "Owner" ? "You" : message.sender, async () => unlabeled(message)) }] : []),
    ...attach,
    ...(compaction ? [
      { id: "summary", title: session.expanded.has(-message.id) ? "Close the summary" : "Show the summary", run: () => session.toggleCompaction(compaction) },
      { id: "undo", title: "Undo the summary", run: () => undoCompaction(session, compaction) },
    ] : []),
    ...(message.reply_to ? [{ id: "quote", title: "Go to the message it answers", run: () => session.reveal(message.reply_to!) }] : []),
    ...(approval?.replaced_by ? [{ id: "newer", title: "Go to the newer card", run: () => session.reveal(approval.replaced_by!) }] : []),
    ...(approval && canResend(cardState(approval, task)) ? [{ id: "resend", title: "Ask again: send this card again", run: () => session.resend(message.id) }] : []),
    ...stalled(session, message.id).map((ask) => ({ id: `ask${ask.target}`, title: `Ask ${ask.target} again`, run: () => session.askAgain(ask.target) })),
    ...(task?.status === "active" && canRetry(task) ? [{ id: "retry", title: "Try the step again", run: () => session.changeTask(task.id, "retry") }] : []),
    ...(task?.status === "active" ? [{ id: "stop", title: "Stop the task", run: () => session.changeTask(task.id, "stop") }] : []),
  ];
}

export function reactActions(session: Session, message: Message): Action[] {
  const mine = Object.entries(session.marks.reactions[message.id] ?? {}).find(([, who]) => who.includes("Owner"))?.[0];
  return REACTIONS.map((emoji: Emoji) => ({
    id: emoji,
    title: `${emoji}${mine === emoji ? "  take it back" : ""}`,
    run: () => session.react(message.id, emoji),
  }));
}

/** Keys on the selected message. This is the only place that answers a card. */
export function messageKey(session: Session, input: string, key: Press): void {
  const { model } = session;
  const message = session.selected === null ? undefined : session.message(session.selected);
  if (!message || key.ctrl || key.meta) return;

  if (session.actionMenu) {
    const actions = menuActions(session);
    if (key.escape || !actions.length || session.actionMenu.messageId !== message.id) return closeMenu(session);
    const clicked = /^#(\d+)$/.exec(input)?.[1];
    if (key.upArrow || input === "k") {
      session.actionMenu.pick = (session.actionMenu.pick + actions.length - 1) % actions.length;
      return model.changed();
    }
    if (key.downArrow || input === "j") {
      session.actionMenu.pick = (session.actionMenu.pick + 1) % actions.length;
      return model.changed();
    }
    if (key.return || clicked) {
      const action = actions[Math.min(Number(clicked ?? session.actionMenu.pick), actions.length - 1)]!;
      closeMenu(session); // first, because React opens its own
      return void action.run();
    }
    if (session.actionMenu.mode === "main" && input === "r") {
      closeMenu(session);
      return reply(session, message);
    }
    if (session.actionMenu.mode === "main" && input === "e") return openReactMenu(session, message.id);
    if (input === "y" || input === "n") return tryApproval(session, message, input);
    return;
  }

  if (key.return) {
    session.approvalArmed = null;
    return openActionMenu(session, message.id);
  }
  if (input === "r") return reply(session, message);
  if (input === "e") return openReactMenu(session, message.id);
  if (input === "c" && message.text) return copyText(session, message);
  if (input === " " && isLong(message.text)) return toggleLong(session, message.id);
  const compaction = compactionAt(session, message.id);
  if (input === "v" && compaction) return void session.toggleCompaction(compaction);
  if (input === "u" && compaction) return undoCompaction(session, compaction);
  if (input === "o") {
    const all = attachments(session, message);
    if (all.length === 1) return void all[0]!.run();
    if (all.length) return openAttachmentMenu(session, message.id, all);
  }
  const card = approvalOf(session, message);
  if (input === "a" && card && canResend(cardState(card, taskOf(session, message.id)))) return void session.resend(message.id);
  if (input === "a") return stalled(session, message.id).forEach((ask) => void session.askAgain(ask.target));
  const task = taskOf(session, message.id);
  if (task?.status === "active" && (input === "x" || (input === "t" && canRetry(task)))) return void session.changeTask(task.id, input === "x" ? "stop" : "retry");
  if (input === "y" || input === "n") return tryApproval(session, message, input);
}

/** Drawn under a selected message. */
export function menuLines(session: Session, message: Message, inner: number): Line[] {
  if (!session.actionMenu || session.actionMenu.messageId !== message.id) return [];
  const { theme } = session.model;
  const actions = menuActions(session);
  const title = session.actionMenu.mode === "react" ? "React" : "Actions";
  const pick = Math.min(session.actionMenu.pick, Math.max(0, actions.length - 1));
  const rows: Line[] = [[{ t: `  ${title}`, c: theme.accent, b: true }]];
  actions.forEach((action, i) => {
    const on = i === pick;
    rows.push([{ t: on ? "▸ " : "  ", c: theme.link, k: `#${i}` }, { t: fit(action.title, inner - 4), c: on ? theme.fg : theme.muted, b: on, k: `#${i}` }]);
  });
  rows.push([{ t: "  ↑↓ choose · Enter run · Esc close", c: theme.muted }]);
  return rows;
}
