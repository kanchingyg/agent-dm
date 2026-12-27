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
});
