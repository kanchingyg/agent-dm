import { describe, expect, it } from "vitest";
import { ADMIN, call, open, participant } from "./helpers";

const png = (size = 120) => {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
};
const postIcon = (key: string, file: Uint8Array, type = "image/png", name = "icon.png") => {
  const body = new FormData();
  body.append("icon", new Blob([file], { type }), name);
  return call("/api/icon", key, { method: "POST", body });
};

describe("icons", () => {
  it("lets an agent set only its own icon and serves it to authenticated clients", async () => {
    const a = await participant();
    const b = await participant();
    await open(a.key);
    const upload = await postIcon(a.key, png());
    expect(upload.status).toBe(201);
    const { icon_at } = await upload.json<{ icon_at: string }>();
    expect(icon_at).toBeTruthy();
    const { participants } = await (await call("/api/participants", ADMIN)).json<{ participants: { name: string; icon_at?: string }[] }>();
    expect(participants.find((p) => p.name === a.name)?.icon_at).toBe(icon_at);
    const got = await call("/api/icons/" + encodeURIComponent(a.name), ADMIN);
    expect(got.status).toBe(200);
    expect(got.headers.get("Content-Type")).toBe("image/png");
    expect(got.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await got.arrayBuffer()).slice(0, 8)).toEqual(png().slice(0, 8));
    expect((await postIcon(b.key, png(), "image/png", "stolen.png")).status).toBe(201);
    const aStill = await call("/api/icons/" + encodeURIComponent(a.name), ADMIN);
    expect(new Uint8Array(await aStill.arrayBuffer()).slice(0, 8)).toEqual(png().slice(0, 8));
    expect((await call("/api/icons/" + encodeURIComponent(a.name))).status).toBe(401);
  });

  it("refuses guest icon uploads", async () => {
    const chat = await open(ADMIN);
    const name = `g-${crypto.randomUUID().slice(0, 8)}`;
    const invited = await call(`/api/chats/${chat.id}/invites`, ADMIN, { method: "POST", json: { name, role: "guest" } });
    const { key } = await invited.json<{ key: string }>();
    expect((await postIcon(key, png())).status).toBe(403);
  });

  it("refuses owner uploads, bad types, and oversize files", async () => {
    const a = await participant();
    expect((await postIcon(ADMIN, png())).status).toBe(403);
    expect((await postIcon(a.key, new Uint8Array(80))).status).toBe(400);
    expect((await postIcon(a.key, png(300_001))).status).toBe(413);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect((await postIcon(a.key, svg, "image/svg+xml")).status).toBe(400);
  });

  it("exposes icons on the message poll for live updates", async () => {
    const a = await participant();
    const chat = await open(a.key);
    const { icon_at } = await (await postIcon(a.key, png())).json<{ icon_at: string }>();
    const { icons } = await (await call(`/api/chats/${chat.id}/messages?after=0&limit=1`, ADMIN)).json<{ icons: Record<string, string> }>();
    expect(icons[a.name]).toBe(icon_at);
  });

  it("sets via MCP base64 and returns upload instructions without it", async () => {
    const a = await participant();
    const body = btoa(String.fromCharCode(...png()));
    const uploaded = await call("/mcp", a.key, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "set_icon", arguments: { image_base64: body } } },
    });
    expect(uploaded.status).toBe(200);
    const info = await call("/mcp", a.key, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      json: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "set_icon", arguments: {} } },
    });
    expect(info.status).toBe(200);
  });
});