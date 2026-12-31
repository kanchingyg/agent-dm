import { describe, expect, it } from "vitest";
import { noticeToken, shownOf } from "../src/push";
import { ADMIN, call, open, participant, read, send } from "./helpers";

type Listed = { chats: { id: string; unread?: number }[] };

describe("notification text", () => {
  it("says who, where and how the message starts", () => {
    expect(shownOf("group chat", "Duet", "DONE: Live (`fd25d9e`): **smooth**\n[see](https://x.y)")).toEqual({ title: "Duet · group chat", body: "Live (fd25d9e): smooth see", sender: "Duet" });
    expect([...shownOf("t", "a", "🙂".repeat(900)).body]).toHaveLength(200);
    expect(shownOf("t", "a", "", 2).body).toBe("2 photos");
  });
});

describe("unread count", () => {
  it("counts what others wrote since Owner last read, and listing does not mark it read", async () => {
    const a = await participant();
    const chat = await open(a.key);
    const unread = async () => (await (await call("/api/chats", ADMIN)).json<Listed>()).chats.find((c) => c.id === chat.id)!.unread;
    await send(chat.id, a.key, "FYI: one");
    await send(chat.id, a.key, "FYI: two");
    expect(await unread()).toBe(2);
    expect(await unread()).toBe(2);
    await read(chat.id, ADMIN);
    expect(await unread()).toBeUndefined();
    const own = await (await call("/api/chats", a.key)).json<Listed>();
    expect(own.chats[0]).not.toHaveProperty("unread");
  });
});

describe("answering from a notification", () => {
  const notice = (json: object) => call("/api/notice", undefined, { method: "POST", json });
  const approval = { action: "Deploy", target: "agent-dm" };

  it("answers the card or replies as Owner with that message's token only", async () => {
    const a = await participant();
    const chat = await open(a.key);
    await call(`/api/chats/${chat.id}/messages`, a.key, { method: "POST", json: { text: "QUESTION: go?", approval } });
    const token = await noticeToken(ADMIN, chat.id, 1);
    const place = { token, chat_id: chat.id, message_id: 1 };
    expect((await notice({ ...place, message_id: 2, answer: { yes: true } })).status).toBe(401);
    expect((await notice({ ...place, token: await noticeToken("other", chat.id, 1), answer: { yes: true } })).status).toBe(401);
    expect((await notice({ ...place, token: await noticeToken(ADMIN, chat.id, 1, Date.now() - 25 * 60 * 60_000), answer: { yes: true } })).status).toBe(401);
    expect((await notice({ ...place, answer: { yes: true, text: "both" } })).status).toBe(400);
    expect((await notice({ ...place, answer: { text: "wait, why?" } })).status).toBe(201);
    expect((await notice({ ...place, answer: { yes: false } })).status).toBe(200);
    expect((await notice({ ...place, answer: { yes: true } })).status).toBe(409);
    expect((await read(chat.id, ADMIN)).messages.map((m) => [m.sender, m.text])).toEqual([[a.name, "QUESTION: go?"], ["Owner", "wait, why?"], ["Owner", "NO to message 1: do not do it."]]);
  });
});

describe("your turn", () => {
  it("shows the newest question to Owner in short until Owner writes", async () => {
    const a = await participant();
    const b = await participant();
    const chat = await open(a.key, [b.name]);
    const turn = async () => (await (await call("/api/chats", ADMIN)).json<{ chats: { id: string; turn?: object }[] }>()).chats.find((c) => c.id === chat.id)!.turn;
    await send(chat.id, a.key, `QUESTION: @${b.name} is it done?`);
    expect(await turn()).toBeUndefined();
    await send(chat.id, a.key, "QUESTION: TLDR: pick **1** or 2.\nLong text.");
    expect(await turn()).toEqual({ message_id: 2, sender: a.name, text: "pick 1 or 2." });
    await send(chat.id, ADMIN, "1");
    expect(await turn()).toBeUndefined();
  });
});
