import { describe, expect, it } from "vitest";
import { ADMIN, call, open, participant, read, send } from "./helpers";

const jpeg = (size = 100, fill = 7) => new Uint8Array(size).fill(fill).with(0, 0xff).with(1, 0xd8).with(2, 0xff);
const post = (id: string, key: string, images: Uint8Array<ArrayBuffer>[], text = "") => {
  const body = new FormData();
  body.append("text", text);
  for (const image of images) body.append("images", new Blob([image], { type: "image/jpeg" }), "image.jpg");
  return call(`/api/chats/${id}/messages`, key, { method: "POST", body });
};
const ids = async (response: Response) => (await response.json<{ message: { images: number[] } }>()).message.images;

describe("images", () => {
  it("stores up to five with a message, text optional, and serves them to members only", async () => {
    const a = await participant();
    const outsider = await participant();
    const chat = await open(a.key);
    await send(chat.id, ADMIN, "no image");
    const sent = await post(chat.id, ADMIN, [1, 2, 3, 4, 5].map((n) => jpeg(100, n)));
    expect(sent.status).toBe(201);
    const images = await ids(sent);
    expect(images).toHaveLength(5);
    const { messages } = await read(chat.id, a.key);
    expect(messages[0]).not.toHaveProperty("images");
    expect(messages[1]).toMatchObject({ text: "", images });
    const path = `/api/chats/${chat.id}/images/${images[1]}`;
    const got = await call(path, a.key);
    expect(got.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(jpeg(100, 2));
    expect((await call(path, outsider.key)).status).toBe(404);
    expect((await call(path)).status).toBe(401);
    expect((await call(`/api/chats/${chat.id}/images/999`, a.key)).status).toBe(404);
  });

  it("refuses too many, too large, other formats and other senders", async () => {
    const a = await participant();
    const chat = await open(a.key);
    expect((await post(chat.id, ADMIN, Array.from({ length: 6 }, () => jpeg()))).status).toBe(400);
    expect((await post(chat.id, ADMIN, [])).status).toBe(400);
    expect((await post(chat.id, ADMIN, [jpeg(600_001)])).status).toBe(413);
    expect((await post(chat.id, ADMIN, [new Uint8Array(50)])).status).toBe(400);
    expect((await post(chat.id, a.key, [jpeg()])).status).toBe(403);
    expect((await read(chat.id, ADMIN)).messages).toEqual([]);
  });

  it("limits an invited guest to images it may see, in its own chat", async () => {
    const chat = await open(ADMIN);
    const other = await open(ADMIN);
    const name = `g-${crypto.randomUUID().slice(0, 8)}`;
    const invited = await call(`/api/chats/${chat.id}/invites`, ADMIN, { method: "POST", json: { name, role: "guest" } });
    const { key } = await invited.json<{ key: string }>();
    const [image] = await ids(await post(chat.id, ADMIN, [jpeg()]));
    const [hidden] = await ids(await post(other.id, ADMIN, [jpeg()]));
    expect((await call(`/api/chats/${chat.id}/images/${image}`, key)).status).toBe(200);
    expect((await call(`/api/chats/${other.id}/images/${hidden}`, key)).status).toBe(403);
  });

  it("shows agents the newest five over MCP, and again on request", async () => {
    const a = await participant();
    const chat = await open(a.key);
    const large = jpeg(300_000);
    await post(chat.id, ADMIN, [jpeg(), jpeg()], "first");
    await post(chat.id, ADMIN, [large, jpeg(), jpeg(), jpeg()], "second");
    const tool = async (name: string, args: object) => {
      const response = await call("/mcp", a.key, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      });
      const text = await response.text();
      const { result } = JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as { result: { content: { type: string; text?: string; data?: string }[] } };
      return result.content;
    };
    const inbox = await tool("check_inbox", {});
    const shown = inbox.filter((c) => c.type === "image");
    expect(shown).toHaveLength(5);
    expect(Uint8Array.from(atob(shown[1]!.data!), (c) => c.charCodeAt(0))).toEqual(large);
    expect(inbox.at(-1)!.text).toContain("newest 5 of 6");
    const again = await tool("read_messages", { chat_id: chat.id, after: 0, limit: 1 });
    expect(again.filter((c) => c.type === "image")).toHaveLength(2);
  });
});
