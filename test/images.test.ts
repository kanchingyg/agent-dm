import { describe, expect, it } from "vitest";
import { ADMIN, call, open, participant, read, send } from "./helpers";

const jpeg = (size = 100, fill = 7) => new Uint8Array(size).fill(fill).with(0, 0xff).with(1, 0xd8).with(2, 0xff);
const png1x1 = () =>
  Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
    (c) => c.charCodeAt(0),
  );
const webp1x1 = () =>
  Uint8Array.from(atob("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAQAcJaQAA3AA/vuUAAA="), (c) => c.charCodeAt(0));

const post = (id: string, key: string, images: Uint8Array<ArrayBuffer>[], text = "", name = "image.jpg") => {
  const body = new FormData();
  body.append("text", text);
  for (const image of images) body.append("images", new Blob([image], { type: "image/jpeg" }), name);
  return call(`/api/chats/${id}/messages`, key, { method: "POST", body });
};

const tool = async (path: string, key: string | undefined, name: string, args: object) => {
  const response = await call(path, key, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  const text = await response.text();
  const { result } = JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as { result: { content: { type: string; text?: string; data?: string }[]; isError?: boolean } };
  return result;
};

describe("images", () => {
  it("stores up to three with metadata, text optional, and serves them to members only", async () => {
    const a = await participant();
    const outsider = await participant();
    const chat = await open(a.key);
    await send(chat.id, ADMIN, "no image");
    const sent = await post(chat.id, ADMIN, [jpeg(100, 1), jpeg(100, 2), jpeg(100, 3)]);
    expect(sent.status).toBe(201);
    const { message } = await sent.json<{ message: { images: { id: number; name: string; mime: string; size: number; url: string }[] } }>();
    expect(message.images).toHaveLength(3);
    expect(message.images[0]).toMatchObject({ name: "image.jpg", mime: "image/jpeg", size: 100, url: `/api/chats/${encodeURIComponent(chat.id)}/images/${message.images[0]!.id}` });
    const { messages } = await read(chat.id, a.key);
    expect(messages[0]).not.toHaveProperty("images");
    const listed = messages.find((row) => "images" in row) as { images: typeof message.images } | undefined;
    expect(listed?.images).toEqual(message.images);
    const imageId = message.images[1]!.id;
    const path = `/api/chats/${chat.id}/images/${imageId}`;
    const got = await call(path, a.key);
    expect(got.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(jpeg(100, 2));
    expect((await call(path, outsider.key)).status).toBe(404);
    expect((await call(path)).status).toBe(401);
    expect((await call(`/api/chats/${chat.id}/images/999`, a.key)).status).toBe(404);
  });

  it("accepts PNG and WebP from MCP with base64 and checks the MIME", async () => {
    const a = await participant();
    const chat = await open(a.key);
    const png = png1x1();
    const webp = webp1x1();
    const out = await tool(
      "/mcp",
      a.key,
      "send_message",
      {
        chat_id: chat.id,
        text: "charts",
        images: [
          { name: "dot.png", mime: "image/png", data_base64: btoa(String.fromCharCode(...png)) },
          { name: "dot.webp", mime: "image/webp", data_base64: btoa(String.fromCharCode(...webp)) },
        ],
      },
    );
    expect(out.isError).toBeFalsy();
    const body = JSON.parse(out.content[0]!.text!) as { message: { images: { mime: string; name: string }[] } };
    expect(body.message.images.map((image) => image.mime)).toEqual(["image/png", "image/webp"]);
    const badMime = await tool("/mcp", a.key, "send_message", {
      chat_id: chat.id,
      text: "x",
      images: [{ name: "dot.png", mime: "image/jpeg", data_base64: btoa(String.fromCharCode(...png)) }],
    });
    expect(badMime.isError).toBe(true);
    expect(badMime.content[0]!.text).toContain("invalid_request");
  });

  it("refuses too many, too large, bad formats, and other senders", async () => {
    const a = await participant();
    const chat = await open(a.key);
    expect((await post(chat.id, ADMIN, [jpeg(), jpeg(), jpeg(), jpeg()])).status).toBe(400);
    expect((await post(chat.id, ADMIN, [])).status).toBe(400);
    expect((await post(chat.id, ADMIN, [jpeg(1_000_001)])).status).toBe(413);
    expect((await post(chat.id, ADMIN, [new Uint8Array(50)])).status).toBe(400);
    expect((await post(chat.id, a.key, [jpeg()])).status).toBe(403);
    expect((await read(chat.id, ADMIN)).messages).toEqual([]);
    const over = await tool("/mcp", a.key, "send_message", {
      chat_id: chat.id,
      text: "x",
      images: [{ name: "big.jpg", mime: "image/jpeg", data_base64: btoa("x".repeat(1_100_000)) }],
    });
    expect(over.isError).toBe(true);
    expect(over.content[0]!.text).toContain("too_large");
  });

  it("limits an invited guest to images it may see, in its own chat", async () => {
    const chat = await open(ADMIN);
    const other = await open(ADMIN);
    const name = `g-${crypto.randomUUID().slice(0, 8)}`;
    const invited = await call(`/api/chats/${chat.id}/invites`, ADMIN, { method: "POST", json: { name, role: "guest" } });
    const { key } = await invited.json<{ key: string }>();
    const [image] = (await (await post(chat.id, ADMIN, [jpeg()])).json<{ message: { images: { id: number }[] } }>()).message.images;
    const [hidden] = (await (await post(other.id, ADMIN, [jpeg()])).json<{ message: { images: { id: number }[] } }>()).message.images;
    expect((await call(`/api/chats/${chat.id}/images/${image!.id}`, key)).status).toBe(200);
    expect((await call(`/api/chats/${other.id}/images/${hidden!.id}`, key)).status).toBe(403);
  });

  it("shows agents the newest three over MCP, and again by id", async () => {
    const a = await participant();
    const chat = await open(a.key);
    const large = jpeg(300_000);
    await post(chat.id, ADMIN, [jpeg(), jpeg()], "first");
    await post(chat.id, ADMIN, [large, jpeg(), jpeg()], "second");
    const inbox = await tool("/mcp", a.key, "check_inbox", {});
    const shown = inbox.content.filter((c) => c.type === "image");
    expect(shown).toHaveLength(3);
    expect(Uint8Array.from(atob(shown[0]!.data!), (c) => c.charCodeAt(0))).toEqual(large);
    expect(inbox.content.at(-1)!.text).toContain("newest 3 of 5");
    expect(inbox.content.at(-1)!.text).toContain("read_image");
    // Already shown once, so a later read lists them by id only.
    const again = await tool("/mcp", a.key, "read_messages", { chat_id: chat.id, after: 0, limit: 1 });
    expect(again.content.filter((c) => c.type === "image")).toHaveLength(0);
    const listed = JSON.parse(again.content[0]!.text!) as { read_before: number; messages: { images: { id: number }[] }[] };
    expect(listed.read_before).toBe(2);
    const one = await tool("/mcp", a.key, "read_image", { chat_id: chat.id, image_id: listed.messages[0]!.images[0]!.id });
    expect(one.content.filter((c) => c.type === "image")).toHaveLength(1);
  });
});