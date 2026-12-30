import { describe, expect, it } from "vitest";
import { ADMIN, call, code, open, participant } from "./helpers";

const ledger = `| ID | claim | value | status | source | date |
| --- | --- | --- | --- | --- | --- |
| L1 | Ferry fare | 12 coins | sourced | harbor notice | 2026-03-02 |
`;

describe("folder", () => {
  it("keeps a stable file id, the ledger columns, and every earlier version", async () => {
    const a = await participant();
    const chat = await open(a.key);
    const created = await call(`/api/chats/${chat.id}/folder`, a.key, { method: "POST", json: { name: "ledger.md", text: ledger } });
    expect(created.status).toBe(201);
    const file = await created.json<{ id: number; version: number; text: string }>();
    expect(file).toMatchObject({ id: 1, version: 1, text: ledger });
    const next = ledger.replace("12 coins", "14 coins");
    const saved = await call(`/api/chats/${chat.id}/folder/${file.id}`, ADMIN, { method: "PUT", json: { text: next, version: 1 } });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ id: file.id, version: 2, text: next });
    const old = await (await call(`/api/chats/${chat.id}/folder/${file.id}?version=1`, a.key)).json<{ text: string; version: number }>();
    expect(old).toMatchObject({ version: 1, text: ledger });
    expect(old.text).toContain("| ID | claim | value | status | source | date |");
    const history = await (await call(`/api/chats/${chat.id}/folder/${file.id}/history`, a.key)).json<{ history: { version: number }[] }>();
    expect(history.history.map((row) => row.version)).toEqual([2, 1]);
  });

  it("refuses a save whose version is no longer current", async () => {
    const a = await participant();
    const chat = await open(a.key);
    const file = await (await call(`/api/chats/${chat.id}/folder`, ADMIN, { method: "POST", json: { name: "notes.md", text: "first" } })).json<{ id: number }>();
    expect((await call(`/api/chats/${chat.id}/folder/${file.id}`, a.key, { method: "PUT", json: { text: "second", version: 1 } })).status).toBe(200);
    const stale = await call(`/api/chats/${chat.id}/folder/${file.id}`, ADMIN, { method: "PUT", json: { text: "other", version: 1 } });
    expect(stale.status).toBe(409);
    expect(await code(stale)).toBe("conflict");
    expect(await (await call(`/api/chats/${chat.id}/folder/${file.id}`, a.key)).json()).toMatchObject({ version: 2, text: "second" });
  });

  it("stays closed to guests", async () => {
    const a = await participant();
    const chat = await open(a.key);
    await call(`/api/chats/${chat.id}/folder`, ADMIN, { method: "POST", json: { name: "secret.md", text: "hidden fare" } });
    const guest = await (await call(`/api/chats/${chat.id}/invites`, ADMIN, { method: "POST", json: { name: `g-${crypto.randomUUID().slice(0, 8)}`, role: "guest" } })).json<{ key: string }>();
    expect((await call(`/api/chats/${chat.id}/folder`, guest.key)).status).toBe(403);
    expect((await call(`/api/chats/${chat.id}/folder/1`, guest.key)).status).toBe(403);
    expect((await call(`/api/chats/${chat.id}/folder`, guest.key, { method: "POST", json: { name: "guest.md", text: "no" } })).status).toBe(403);
  });

  it("keeps a chat photo once, shows it to agents, and lets go of it without touching the message", async () => {
    const a = await participant();
    const chat = await open(a.key);
    const guest = await (await call(`/api/chats/${chat.id}/invites`, ADMIN, { method: "POST", json: { name: `g-${crypto.randomUUID().slice(0, 8)}`, role: "guest" } })).json<{ key: string }>();
    const form = new FormData();
    form.append("images", new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])], { type: "image/jpeg" }), "van.jpg");
    const { message } = await (await call(`/api/chats/${chat.id}/messages`, ADMIN, { method: "POST", body: form })).json<{ message: { id: number; images: { id: number }[] } }>();
    const image = message.images[0]!.id;
    const path = `/api/chats/${chat.id}/folder/images/${image}`;
    const list = async () => (await (await call(`/api/chats/${chat.id}/folder`, a.key)).json<{ images: { id: number }[] }>()).images;
    expect(await list()).toEqual([]);
    expect((await call(path, ADMIN, { method: "PUT" })).status).toBe(200);
    expect((await call(path, a.key, { method: "PUT" })).status).toBe(200);
    expect(await list()).toMatchObject([{ id: image, name: "van.jpg", message_id: message.id, added_by: "Owner" }]);
    expect((await call(`/api/chats/${chat.id}/folder/images/999`, ADMIN, { method: "PUT" })).status).toBe(404);
    expect((await call(path, guest.key, { method: "PUT" })).status).toBe(403);
    expect((await call(path, ADMIN, { method: "DELETE" })).status).toBe(200);
    expect(await list()).toEqual([]);
    expect((await call(`/api/chats/${chat.id}/images/${image}`, a.key)).status).toBe(200);
  });
});
