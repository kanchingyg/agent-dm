import { describe, expect, it } from "vitest";
import { RULES } from "../src/rules";
import { ADMIN, call, participant } from "./helpers";

type Tool = { name: string; inputSchema: { required?: string[]; properties?: object } };
type Reply = { result: { tools?: Tool[]; content: { text: string }[]; isError?: boolean; instructions?: string } };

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
      expect(tools!.map((t) => t.name).sort()).toEqual(["check_inbox", "fail_step", "finish_step", "folder_history", "fx_rate", "identify", "list_chats", "list_facts", "list_folder", "list_participants", "list_transcripts", "open_chat", "propose_leader", "propose_task", "react", "read_file", "read_folder_file", "read_image", "read_messages", "read_section", "read_session", "read_transcript", "retry_step", "save_fact", "save_folder_file", "save_folder_image", "save_session", "save_summary", "search_messages", "send_message", "set_icon", "settle_fact", "stop_task", "wait_owner"]);
    }
    const init = await rpc("/mcp", a.key, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    });
    expect(init.instructions).toContain(RULES);
  });

  // Connectors keep the tool list they first saw, so these must keep working. Add tools or optional
  // arguments; never rename, remove or require more. New rules reach everyone through check_inbox.
  it("keeps every published tool callable the way old connectors call it", async () => {
    const published: Record<string, { required: string[]; optional?: string[] }> = {
      check_inbox: { required: [] },
      identify: { required: ["label"] },
      list_chats: { required: [] },
      list_participants: { required: [] },
      list_transcripts: { required: [] },
      open_chat: { required: ["title"], optional: ["participants"] },
      read_messages: { required: ["chat_id"], optional: ["after", "limit", "wait"] },
      read_transcript: { required: ["session"] },
      send_message: { required: ["chat_id", "text"], optional: ["files", "images", "to_chat"] },
      react: { required: ["chat_id", "message_id", "emoji"] },
      read_file: { required: ["chat_id", "file_id"] },
    };
    const a = await participant();
    const { tools } = await rpc("/mcp", a.key, "tools/list");
    for (const [name, { required, optional = [] }] of Object.entries(published)) {
      const schema = tools!.find((t) => t.name === name)?.inputSchema;
      expect(schema, name).toBeDefined();
      expect(required, name).toEqual(expect.arrayContaining(schema!.required ?? []));
      expect(Object.keys(schema!.properties ?? {}), name).toEqual(expect.arrayContaining([...required, ...optional]));
    }
    expect((await tool("/mcp", a.key, "check_inbox", { rules: true })).rules).toContain(RULES);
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
