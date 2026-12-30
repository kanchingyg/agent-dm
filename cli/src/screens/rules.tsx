import { snippet } from "../clean";
import { wrap } from "../lines";
import type { Model } from "../model";
import type { ApprovalRule, Rules } from "../types";
import { confirm, type Item, Lines, List, Screen, useLoad, useModel } from "../ui/kit";
import { type Choice, close, Menu, openForm } from "./keys";

/** What every agent is told, what is approved without asking, and how Enter works here. */
export function openRules(model: Model): void {
  model.push(<RulesScreen />);
}

const ABOUT = "Agents get these each time they check their inbox. They are instructions, not a lock: to block an action for certain, limit the connector in Claude or Grok.";
const AUTO = "A card is answered Yes only when the chat, a normal push, the repository and the branch all match. Anything else still asks.";
const box = (on: boolean) => (on ? "[x]" : "[ ]");
const nameOf = (rule: ApprovalRule) => `${rule.enabled ? "On" : "Off"} · push ${rule.repo} ${rule.branch}`;
const titleOf = (model: Model, chatId: string) => model.chats.find((chat) => chat.id === chatId)?.title;

function RulesScreen() {
  const model = useModel();
  const { api, prefs, theme } = model;
  const { data, error, reload } = useLoad(async () => {
    const [rules, approvals] = await Promise.all([api.rules(), api.approvalRules()]);
    return { rules, approvals };
  });
  // Both rules are saved together, so the other one is read again first.
  const save = async (change: Partial<Rules>) => {
    await api.setRules({ ...(await api.rules()), ...change });
    await reload();
  };
  const items: (Item & { run: () => void })[] = [
    ...(data ? [
      { id: "readonly", group: "Agent rules", title: `${box(data.rules.readOnly)} Read-only: look, do not change anything`, run: () => void model.change(["rules"], () => save({ readOnly: !data.rules.readOnly })) },
      { id: "extra", group: "Agent rules", title: "Anything else they should follow", note: snippet(data.rules.extra) || "Nothing yet", run: () => openForm(model, {
        title: "Agent rules",
        text: ABOUT,
        fields: [{ id: "extra", label: "Anything else they should follow", type: "long", value: data.rules.extra, max: 1000 }],
        submit: "Save",
        optional: true,
        run: ({ extra }) => save({ extra }),
      }) },
      ...data.approvals.map((rule) => ({ id: `rule${rule.id}`, group: "Auto-approve", title: nameOf(rule), note: [titleOf(model, rule.chat_id), rule.chat_id].filter(Boolean).join(" · "), run: () => openRule(model, rule, reload) })),
      { id: "add", group: "Auto-approve", title: "+ Add a rule", run: () => editRule(model, null, reload) },
    ] : []),
    { id: "enter", group: "This device", title: `${box(prefs.enterSends)} Press Enter to send`, note: "When off, Enter starts a new line.", run: () => model.set({ enterSends: !prefs.enterSends }) },
  ];
  return (
    <Screen title="Agent rules" keys="↑↓ Enter">
      {({ width, height }) => {
        const waiting = error || !data ? [...wrap([{ t: error || "Loading…", c: error ? theme.err : theme.muted }], width), []] : [];
        return (
          <>
            <Lines lines={waiting} width={width} />
            <List items={items} width={width} height={height - waiting.length} onPick={(item) => items.find((one) => one.id === item.id)?.run()} />
          </>
        );
      }}
    </Screen>
  );
}

function openRule(model: Model, rule: ApprovalRule, reload: () => Promise<void>): void {
  const run = (change: () => Promise<unknown>) => void model.change(["rule"], async () => {
    await change();
    close(model, screen);
    await reload();
  });
  const choices: Choice[] = [
    { id: "switch", title: rule.enabled ? "Disable" : "Enable", run: () => run(() => model.api.setApprovalRule(rule.id, { enabled: !rule.enabled })) },
    { id: "change", title: "Change", run: () => {
      close(model, screen);
      editRule(model, rule, reload);
    } },
    { id: "remove", title: "Remove", color: model.theme.err, run: () => confirm(model, `Remove this rule? Pushes to ${rule.repo} ${rule.branch} will ask you again.`, "Remove", () => run(() => model.api.removeApprovalRule(rule.id))) },
  ];
  const screen = <Menu title={nameOf(rule)} text={AUTO} choices={choices} />;
  model.push(screen);
}

function editRule(model: Model, rule: ApprovalRule | null, reload: () => Promise<void>): void {
  const chatId = rule?.chat_id ?? model.session.chatId ?? "";
  const title = titleOf(model, chatId);
  openForm(model, {
    title: rule ? "Change rule" : "Add rule",
    text: AUTO,
    fields: [
      { id: "chat_id", label: title ? `Chat id (${rule ? "now" : "the open chat"}: ${title})` : "Chat id", value: chatId, max: 80 },
      { id: "repo", label: "Repository", value: rule?.repo, placeholder: "owner/name", max: 200 },
      { id: "branch", label: "Branch", value: rule?.branch, max: 100 },
    ],
    submit: rule ? "Save rule" : "Add rule",
    run: async (values) => {
      const body = { chat_id: values.chat_id!, repo: values.repo!, branch: values.branch! };
      await (rule ? model.api.setApprovalRule(rule.id, body) : model.api.addApprovalRule(body));
      await reload();
    },
  });
}
