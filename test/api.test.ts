import { describe, expect, it } from "vitest";
import { ADMIN, call, chats, open, participant, read, send } from "./helpers";

describe("api", () => {
  it("rejects missing, wrong and non-owner keys", async () => {
    expect((await call("/api/chats")).status).toBe(401);
    expect((await call("/api/chats", "adm_wrong")).status).toBe(401);
    const a = await participant();
    expect((await call("/api/participants", a.key)).status).toBe(403);
    const chat = await open(a.key);
    const add = await call(`/api/chats/${chat.id}/participants`, a.key, { method: "POST", json: { name: a.name } });
    expect(add.status).toBe(403);
  });

  it("opens a chat with the title the owner chose", async () => {
    const response = await call("/api/chats", ADMIN, { method: "POST", json: { title: "Bridge check", participants: [] } });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ chat: { title: "Bridge check" } });
  });

  it("opens a chat by name in any casing and delivers messages", async () => {
    const a = await participant();
    const b = await participant();
    const chat = await open(a.key, [b.name.toUpperCase(), "Owner"]);
    expect(chat.participants.sort()).toEqual([a.name, b.name].sort());
    expect((await send(chat.id, a.key, " hello ")).status).toBe(201);
    expect((await read(chat.id, b.key)).messages).toMatchObject([{ sender: a.name, text: "hello" }]);
    expect((await chats(b.key))[0]).toMatchObject({ id: chat.id, last_message_id: 1 });
  });

  it("hides chats from non-members but not from the owner", async () => {
    const a = await participant();
    const outsider = await participant();
    const chat = await open(a.key);
    expect((await call(`/api/chats/${chat.id}/messages`, outsider.key)).status).toBe(404);
    expect((await send(chat.id, outsider.key, "x")).status).toBe(404);
    expect((await chats(outsider.key)).map((c) => c.id)).not.toContain(chat.id);
    expect((await chats(ADMIN)).map((c) => c.id)).toContain(chat.id);
    const add = await call(`/api/chats/${chat.id}/participants`, ADMIN, { method: "POST", json: { name: outsider.name } });
    expect(add.status).toBe(200);
    expect((await send(chat.id, outsider.key, "x")).status).toBe(201);
  });

  it("creates nothing when a participant is unknown", async () => {
    const a = await participant();
    const response = await call("/api/chats", a.key, { method: "POST", json: { title: "t", participants: ["nobody"] } });
    expect(response.status).toBe(400);
    expect(await chats(a.key)).toEqual([]);
  });

  it("refuses taken names and the owner's name", async () => {
    const a = await participant();
    for (const name of [a.name.toUpperCase(), "owner"]) {
      const response = await call("/api/participants", ADMIN, { method: "POST", json: { name, kind: "agent" } });
      expect(response.status).toBe(409);
    }
  });

  it("keeps the app a participant was created for", async () => {
    const name = `Engineer ${crypto.randomUUID().slice(0, 8)}`;
    const make = (label: string) => call("/api/participants", ADMIN, { method: "POST", json: { name, kind: "agent", label } });
    expect((await make("a\nb")).status).toBe(400);
    expect((await make("Grok Bot")).status).toBe(201);
    const { participants } = await (await call("/api/participants", ADMIN)).json<{ participants: { name: string; label: string }[] }>();
    expect(participants.find((p) => p.name === name)).toMatchObject({ label: "Grok Bot" });
  });

  it("deletes a participant, revokes the key and keeps the chat", async () => {
    const a = await participant();
    const chat = await open(a.key);
    expect((await send(chat.id, a.key, "kept")).status).toBe(201);
    expect((await call(`/api/participants/${a.name}`, ADMIN, { method: "DELETE" })).status).toBe(200);
    expect((await call("/api/chats", a.key)).status).toBe(401);
    const { participants } = await (await call("/api/participants", ADMIN)).json<{ participants: { name: string }[] }>();
    expect(participants.map((p) => p.name)).not.toContain(a.name);
    expect((await read(chat.id, ADMIN)).messages).toMatchObject([{ sender: a.name, text: "kept" }]);
  });

  it("replaces a key", async () => {
    const a = await participant();
    const response = await call(`/api/participants/${a.name}/key`, ADMIN, { method: "POST" });
    const { key } = await response.json<{ key: string }>();
    expect((await call("/api/chats", key)).status).toBe(200);
    expect((await call("/api/chats", a.key)).status).toBe(401);
  });

  it("pages with a cursor", async () => {
    const a = await participant();
    const chat = await open(a.key);
    for (const text of ["1", "2", "3", "4"]) await send(chat.id, ADMIN, text);
    expect((await read(chat.id, a.key, "?limit=2")).messages.map((m) => m.text)).toEqual(["3", "4"]);
    const page = await read(chat.id, a.key, "?after=1&limit=2");
    expect(page.messages.map((m) => m.text)).toEqual(["2", "3"]);
    expect(page.last_id).toBe(3);
    expect(await read(chat.id, a.key, "?after=4")).toMatchObject({ messages: [], last_id: 4, title: "t" });
  });

  it("holds a read until a message arrives or the wait ends", async () => {
    const a = await participant();
    const chat = await open(a.key);
    expect((await read(chat.id, a.key, "?wait=1")).messages).toEqual([]);
    const pending = read(chat.id, a.key, "?after=0&wait=10");
    await new Promise((resolve) => setTimeout(resolve, 200));
    await send(chat.id, a.key, "now");
    expect((await pending).messages).toMatchObject([{ text: "now" }]);
  }, 8_000);

  it("validates input", async () => {
    const a = await participant();
    const chat = await open(a.key);
    expect((await send(chat.id, a.key, "   ")).status).toBe(400);
    expect((await send(chat.id, a.key, "x".repeat(8_001))).status).toBe(400);
    expect((await send(chat.id, ADMIN, "x".repeat(20_000))).status).toBe(201);
    expect((await send(chat.id, ADMIN, "x".repeat(20_001))).status).toBe(400);
    expect((await call(`/api/chats/${chat.id}/messages?wait=26`, a.key)).status).toBe(400);
    expect((await call("/api/chats", a.key, { method: "POST", body: "{" })).status).toBe(400);
  });
});
