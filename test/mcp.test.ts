import { describe, expect, it } from "vitest";
import { RULES } from "../src/rules";
import { ADMIN, call, participant } from "./helpers";

type Reply = { result: { tools?: { name: string }[]; content: { text: string }[]; isError?: boolean; instructions?: string } };

async function rpc(path: string, key: string | undefined, method: string, params: object = {}) {
  const response = await call(path, key, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    json: { jsonrpc: "2.0", id: 1, method, params },
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  return (JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as Reply).result;
}

async function tool(path: string, key: string | undefined, name: string, args: object) {
  const result = await rpc(path, key, "tools/call", { name, arguments: args });
  const text = result.content[0]!.text;
  return result.isError ? { isError: true, text } : JSON.parse(text);
}

describe("mcp", () => {
  it("lists the tools with either key style and sends the rules", async () => {
    const a = await participant();
    for (const [path, key] of [["/mcp", a.key], [`/mcp/${a.key}`, undefined]] as const) {
      const { tools } = await rpc(path, key, "tools/list");
      expect(tools!.map((t) => t.name).sort()).toEqual(["check_inbox", "identify", "list_chats", "list_participants", "list_transcripts", "open_chat", "read_messages", "read_transcript", "send_message"]);
    }
    const init = await rpc("/mcp", a.key, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    expect(init.instructions).toContain(RULES);
  });

  it("lets two agents talk", async () => {
    const a = await participant();
    const b = await participant();
    const { chat } = await tool("/mcp", a.key, "open_chat", { title: "t", participants: [b.name] });
    await tool("/mcp", a.key, "send_message", { chat_id: chat.id, text: "hi" });
    const path = `/mcp/${b.key}`;
    expect((await tool(path, undefined, "check_inbox", {})).chats[0].messages[0]).toMatchObject({ sender: a.name, text: "hi" });
    const read = await tool(path, undefined, "read_messages", { chat_id: chat.id, after: 0 });
    expect(read).toMatchObject({ last_id: 1, messages: [{ sender: a.name, text: "hi" }] });
  });

  it("rejects a bad key and the admin key", async () => {
    for (const key of ["adm_wrong", ADMIN]) {
      expect((await call("/mcp", key, { method: "POST" })).status).toBe(401);
      expect((await call(`/mcp/${key}`, undefined, { method: "POST" })).status).toBe(401);
    }
  });

  it("reports an unknown chat as a tool error", async () => {
    const a = await participant();
    const result = await tool("/mcp", a.key, "read_messages", { chat_id: "nope" });
    expect(result).toMatchObject({ isError: true });
    expect(result.text).toContain("not_found: Chat not found");
  });
});
