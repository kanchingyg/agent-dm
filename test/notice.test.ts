import { describe, expect, it } from "vitest";
import { shownOf } from "../src/push";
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
