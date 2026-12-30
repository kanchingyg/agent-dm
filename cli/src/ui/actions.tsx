import { copy, openLink } from "../mac/system";
import type { Press } from "../edit";
import { openImage } from "../screens/image";
import { openFile, openReader } from "../screens/room";
import type { Session } from "../session";
import { type Compaction, type Emoji, type Message, REACTIONS } from "../types";
import { confirm, type Item, List, Screen, useModel } from "./kit";
import { approvalOf, canResend, canRetry, cardState, compactionAt, footers, isLong, taskOf } from "./message";

type Action = { id: string; title: string; run: () => unknown };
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

const reply = (session: Session, message: Message) => {
  session.setReply(message);
  session.model.focus = "box";
  session.model.changed();
};
const copyText = (session: Session, message: Message) => {
  copy(message.text);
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

/** Keys on the selected message. This is the only place that answers a card. */
export function messageKey(session: Session, input: string, key: Press): void {
  const { model } = session;
  const message = session.selected === null ? undefined : session.message(session.selected);
  if (!message || key.ctrl || key.meta) return;
  if (key.return) {
    session.approvalArmed = null;
    return model.push(<Actions session={session} message={message} />);
  }
  if (input === "r") return reply(session, message);
  if (input === "e") {
    session.approvalArmed = null;
    return model.push(<React session={session} message={message} />);
  }
  if (input === "c" && message.text) return copyText(session, message);
  if (input === " " && isLong(message.text)) return toggleLong(session, message.id);
  const compaction = compactionAt(session, message.id);
  if (input === "v" && compaction) return void session.toggleCompaction(compaction);
  if (input === "u" && compaction) return undoCompaction(session, compaction);
  if (input === "o") {
    const all = attachments(session, message);
    if (all.length === 1) return void all[0]!.run();
    if (all.length) return model.push(<Pick title="Open" actions={all} />);
    return;
  }
  const card = approvalOf(session, message);
  if (input === "a" && card && canResend(cardState(card, taskOf(session, message.id)))) return void session.resend(message.id);
  if (input === "a") return stalled(session, message.id).forEach((ask) => void session.askAgain(ask.target));
  const task = taskOf(session, message.id);
  if (task?.status === "active" && (input === "x" || (input === "t" && canRetry(task)))) return void session.changeTask(task.id, input === "x" ? "stop" : "retry");
  if (input === "y" || input === "n") return tryApproval(session, message, input);
}

function Pick({ title, actions }: { title: string; actions: Action[] }) {
  const model = useModel();
  return (
    <Screen title={title} keys="↑↓ Enter">
      {(size) => <List {...size} items={actions.map(({ id, title }): Item => ({ id, title }))}
        onPick={(item) => {
          model.pop();
          actions.find((action) => action.id === item.id)!.run();
        }} />}
    </Screen>
  );
}

function Actions({ session, message }: { session: Session; message: Message }) {
  const { model } = session;
  const task = taskOf(session, message.id);
  const approval = approvalOf(session, message);
  const compaction = compactionAt(session, message.id);
  return (
    <Pick title={`${message.sender === "Owner" ? "You" : message.sender}: message ${message.id}`}
      actions={[
        { id: "reply", title: "Reply", run: () => reply(session, message) },
        { id: "react", title: "React", run: () => model.push(<React session={session} message={message} />) },
        ...(message.text ? [{ id: "copy", title: "Copy", run: () => copyText(session, message) }] : []),
        ...(isLong(message.text) ? [{ id: "long", title: session.expanded.has(message.id) ? "Show less" : "Show more", run: () => toggleLong(session, message.id) }] : []),
        ...(message.text ? [{ id: "read", title: "Open in the reader", run: () => openReader(model, message.sender === "Owner" ? "You" : message.sender, async () => message.text) }] : []),
        ...attachments(session, message),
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
      ]} />
  );
}

function React({ session, message }: { session: Session; message: Message }) {
  const mine = Object.entries(session.marks.reactions[message.id] ?? {}).find(([, who]) => who.includes("Owner"))?.[0];
  return <Pick title="React" actions={REACTIONS.map((emoji: Emoji) => ({ id: emoji, title: `${emoji}${mine === emoji ? "  take it back" : ""}`, run: () => session.react(message.id, emoji) }))} />;
}
