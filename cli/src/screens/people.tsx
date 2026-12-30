import { Notice } from "../api";
import { copy } from "../mac/system";
import type { Model } from "../model";
import { type App, appOf, APPS, brandOf, connectionRows, GROUPS, groupOf, HOOK_ASK, invitePrompt } from "../setup";
import { clock, when } from "../time";
import type { Made, Person } from "../types";
import { confirm, type Item, List, Screen, useModel } from "../ui/kit";
import { type Choice, close, Menu, openForm, showRows } from "./keys";

/** Everyone, their keys and pings. With a chat, who is in it and what each one does there. */
export function openPeople(model: Model, chatId: string | null): void {
  model.push(<People chatId={chatId} />);
  void model.refresh();
}

const chatOf = (model: Model, chatId: string | null) => model.chats.find((chat) => chat.id === chatId);
const showKey = (model: Model, { participant: { name }, key }: Made, app: App) => showRows(model, `Connect ${name}`, connectionRows(model.api.origin, name, key, app));

function stateOf(p: Person): string {
  if (p.seat) return p.seat === "session" ? "Your session" : p.seat === "guest" ? "Guest" : "";
  if (p.kind === "human") return "Person";
  return p.wake_retry_at ? `Rate limited until ${when(p.wake_retry_at)}` : p.next_wake_at ? `next wake ${clock(p.next_wake_at)}` : p.wake_failed ? "Wake failed, retrying" : p.silent ? "Pinged, no answer" : p.wakes ? "Wakes on new messages" : "Must be told to check";
}

/** What an agent says it is, unless its name or its group already says so. */
function labelOf(p: Person, group: string): string {
  const label = p.seat || !p.label ? "" : p.label;
  const [a, b] = [label.toLowerCase(), p.name.toLowerCase()];
  return a.includes(b) || b.includes(a) || label === group ? "" : label;
}

function People({ chatId }: { chatId: string | null }) {
  const model = useModel();
  const chat = chatOf(model, chatId);
  const people = [...model.people.values()];
  const items: Item[] = [
    { id: "+new", title: "+ Add someone new", ...(!people.length && { note: "Nobody yet. Pick an app to add your first agent." }) },
    ...(chat ? [{ id: "+invite", title: "+ Invite one session to this chat only" }] : []),
    ...GROUPS.flatMap(([id, group]) => people.filter((p) => groupOf(p) === id).map((p): Item => {
      const inChat = !p.seat && chat?.participants.includes(p.name);
      const area = inChat && chat?.areas[p.name];
      return {
        id: `@${p.name}`,
        title: p.name,
        group,
        color: model.face(p.name).color,
        note: [inChat && (chat?.leader === p.name ? "In this chat, leader" : "In this chat"), stateOf(p), labelOf(p, group), area && `Responsible for: ${area}`].filter(Boolean).join(" · "),
      };
    })),
  ];
  return (
    <Screen title={chat ? "Add to this chat" : "Participants and keys"} keys="↑↓ Enter">
      {({ width, height }) => (
        <List items={items} width={width} height={height} onPick={({ id }) => {
          if (id === "+new") pickApp(model, chatId);
          else if (id === "+invite") invite(model, chatId!);
          else openPerson(model, chatId, id.slice(1));
        }} />
      )}
    </Screen>
  );
}

function openPerson(model: Model, chatId: string | null, name: string): void {
  const done = () => close(model, screen);
  const screen = <PersonMenu chatId={chatId} name={name} done={done} />;
  model.push(screen);
}
function PersonMenu({ chatId, name, done }: { chatId: string | null; name: string; done: () => void }) {
  const model = useModel();
  const p = model.people.get(name);
  const chat = chatOf(model, chatId);
  const choices: Choice[] = [];
  const add = (title: string, run: () => void, note?: string, color?: string) => choices.push({ id: title, title, run, note, color });
  const drop = (verb: string) => add(verb, () => confirm(model, `${verb} ${name}? Its key stops working. Chat history stays.`, `${verb} ${name}`, () => model.change([name], async () => {
    await model.api.removePerson(name);
    done();
  })), undefined, model.theme.err);
  const pings = p?.kind === "agent" && (() => model.push(<Pings name={name} />));
  if (p?.seat) drop("Remove");
  else if (p && chat) {
    const inChat = chat.participants.includes(name);
    if (!inChat) add("Add to this chat", () => void model.change([chat.id], (id) => model.api.addToChat(id, name)));
    if (pings && !p.wakes) add("Set up pings", pings);
    if (inChat && pings && p.wakes) {
      const leads = chat.leader === name;
      add(leads ? "Remove as leader" : "Make leader", () => void model.change([chat.id], (id) => model.api.updateChat(id, { leader: leads ? "" : name })),
        leads ? "Without a leader, everyone wakes." : "Only the leader wakes when you name nobody.");
    }
    if (inChat && pings) add("Responsible for…", () => openForm(model, {
      title: `What ${name} is responsible for here`,
      fields: [{ id: "area", label: "Responsible for", value: chat.areas[name], max: 120, hint: "Empty means no area." }],
      submit: "Save",
      optional: true,
      run: async ({ area }) => {
        await model.api.setArea(chat.id, name, area!);
        void model.refresh();
      },
    }), chat.areas[name]);
  } else if (p) {
    if (pings) add(p.wakes ? "Pings" : "Set up pings", pings);
    add("New key", () => confirm(model, `Make a new key for ${name}? The old key stops working.`, "Make a new key", async () => showKey(model, await model.api.newKey(name), appOf(p))));
    drop("Delete");
  }
  return <Menu title={name} text={p && [stateOf(p), !p.seat && chat?.participants.includes(name) && "In this chat"].filter(Boolean).join(" · ")} choices={choices} />;
}

function Pings({ name }: { name: string }) {
  const model = useModel();
  const p = model.people.get(name);
  const grok = !!p && ["grok", ""].includes(brandOf(p)); // these steps are Grok's
  const choices: Choice[] = [
    ...(grok ? [{ id: "ask", title: "Copy the message for Grok Bot", run: () => {
      copy(HOOK_ASK);
      model.say("Copied.");
    } }] : []),
    { id: "set", title: "Enter the URL and key", run: () => openForm(model, {
      title: `Wake ${name} on new messages`,
      fields: [
        { id: "url", label: "URL (https)", max: 2000 },
        { id: "token", label: "Key or token", type: "secret", max: 500 },
      ],
      submit: "Save and test",
      run: async ({ url, token }) => {
        if (!/^https:\/\/./.test(url!)) throw new Notice("The URL must start with https://");
        const { delivered } = await model.api.setWebhook(name, url!, token!);
        void model.refresh();
        if (!delivered) throw new Notice("Saved, but the test ping was refused. Check the URL and key.");
        model.say("Saved. The test ping was accepted.");
      },
    }) },
    { id: "gap", title: "Wake gap", note: `${p?.wake_gap_min ?? 0} min`, run: () => openForm(model, {
      title: `Wake gap for ${name}`,
      fields: [{ id: "gap", label: "Minutes between wakes (0 = off)", value: String(p?.wake_gap_min ?? 0), max: 4 }],
      submit: "Save",
      run: async ({ gap }) => {
        const minutes = Number(gap);
        if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) throw new Notice("Use a whole number of minutes, from 0 to 1440.");
        await model.api.setWakeGap(name, minutes);
        void model.refresh();
      },
    }) },
    ...(p?.wakes ? [{ id: "remove", title: "Remove", color: model.theme.err, run: () => confirm(model, `Remove the pings of ${name}? It must then be told to check.`, "Remove", () => model.change([name], model.api.removeWebhook)) }] : []),
  ];
  return <Menu title={`Wake ${name} on new messages`} choices={choices} text={[
    "Pinged when a chat has news, once until the agent reads. Use a Grok Bot routine webhook or a Claude scheduled-task API trigger.",
    ...(grok ? ["Grok Bot: send it this message, then copy the URL and key from the routine's Webhook section.", HOOK_ASK] : []),
  ].join("\n")} />;
}

function pickApp(model: Model, chatId: string | null): void {
  const choices = (Object.keys(APPS) as App[]).map((app): Choice => ({ id: app, title: APPS[app].title, note: APPS[app].note, run: () => {
    close(model, screen);
    create(model, chatId, app);
  } }));
  const screen = <Menu title="Add someone new" choices={choices} />;
  model.push(screen);
}

function create(model: Model, chatId: string | null, app: App): void {
  const { title, field, example, note, label } = APPS[app];
  openForm(model, {
    title: `Add someone new: ${title}`,
    text: note,
    fields: [{ id: "name", label: field, placeholder: example, max: 40 }],
    submit: chatId ? "Create and add" : "Create",
    run: async ({ name }) => {
      const made = await model.api.createPerson(name!, app === "human" ? "human" : "agent", label);
      showKey(model, made, app); // first: a failed add below must not lose the key
      if (chatId) void model.change([chatId], (id) => model.api.addToChat(id, made.participant.name));
      else void model.refresh();
    },
  });
}

function invite(model: Model, chatId: string): void {
  openForm(model, {
    title: "Invite one session to this chat only",
    fields: [
      { id: "name", label: "Name it", placeholder: "Cursor login fix", max: 40 },
      { id: "role", label: "Whose is it", type: "choice", options: [{ value: "session", label: "Mine" }, { value: "guest", label: "Someone else's" }], hint: "Someone else's sees only your messages and ones that @name it." },
    ],
    submit: "Get the prompt",
    run: async ({ name, role }) => {
      const chat = chatOf(model, chatId);
      if (!chat) throw new Notice("This chat is gone.");
      const made = await model.api.invite(chatId, name!, role as "session" | "guest");
      showRows(model, `Invite for ${made.name}`, [{ label: "Paste this into the new session", value: invitePrompt(model.api.origin, made, chat), button: "Copy prompt" }]);
      void model.refresh();
    },
  });
}
