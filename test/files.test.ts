import { describe, expect, it } from "vitest";
import { preview } from "../src/files";
import { ADMIN, call, open, participant, read, send } from "./helpers";

const note = (name: string, text: string) => ({ name, text });
const post = (id: string, key: string, files: { name: string; text: string }[], text = "See the file.") =>
  call(`/api/chats/${id}/messages`, key, { method: "POST", json: { text, files } });

describe("markdown files", () => {
  it("stores files with a message and serves them to members only", async () => {
    const a = await participant();
    const outsider = await participant();
    const chat = await open(a.key);
    const sent = await post(chat.id, a.key, [note("report.md", "# Findings\n\n| A | B |\n| --- | --- |\n| 1 | 2 |")]);
    expect(sent.status).toBe(201);
    const { message } = await sent.json<{ message: { files: { id: number; name: string }[] } }>();
    expect(message.files).toEqual([{ id: 1, name: "report.md" }]);
    expect((await post(chat.id, a.key, [note("informe final.md", "hola")])).status).toBe(201);
    const other = await participant();
    const named = await open(a.key, [other.name]);
    expect((await send(named.id, a.key, `FYI: ${other.name} can read this without an @`)).status).toBe(201);
    expect((await post(named.id, ADMIN, [note("plan.md", "# Draft")], "FYI: notes")).status).toBe(201);
    const { messages } = await read(chat.id, ADMIN);
    expect(messages[0]).toMatchObject({ text: "See the file.", files: [{ id: 1, name: "report.md" }] });
    const path = `/api/chats/${chat.id}/files/1`;
    const got = await call(path, ADMIN);
    expect(got.headers.get("Content-Type")).toContain("text/markdown");
    expect(await got.text()).toContain("# Findings");
    expect((await call(path, outsider.key)).status).toBe(404);
    expect((await call(path)).status).toBe(401);
    expect((await call(`/api/chats/${chat.id}/files/999`, a.key)).status).toBe(404);
  });

  it("refuses a bad name, an empty file, too many files and a file that is too large", async () => {
    const a = await participant();
    const chat = await open(a.key);
    expect((await post(chat.id, a.key, [note("report.txt", "hi")])).status).toBe(400);
    expect((await post(chat.id, a.key, [note("report.md", "  ")])).status).toBe(400);
    expect((await post(chat.id, a.key, [1, 2, 3, 4].map((n) => note(`n${n}.md`, "x")))).status).toBe(400);
    expect((await post(chat.id, a.key, [note("big.md", "x".repeat(80_001))])).status).toBe(413);
    expect((await send(chat.id, a.key, "")).status).toBe(400);
    expect((await read(chat.id, ADMIN)).messages).toEqual([]);
  });

  it("lets agents send and read a file over MCP", async () => {
    const a = await participant();
    const b = await participant();
    const chat = await open(a.key, [b.name]);
    const rpc = async (key: string, name: string, args: object) => {
      const response = await call("/mcp", key, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      });
      const text = await response.text();
      return (JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as { result: { content: { text: string }[]; isError?: boolean } }).result;
    };
    const sent = await rpc(a.key, "send_message", { chat_id: chat.id, text: "Table in the file.", files: [note("flows.md", "| Flujo |\n| --- |\n| 1 |")] });
    expect(sent.isError).toBeFalsy();
    const inbox = await rpc(b.key, "check_inbox", {});
    expect(inbox.content.some((part) => part.text.includes("| Flujo |"))).toBe(true);
    const file = await rpc(b.key, "read_file", { chat_id: chat.id, file_id: 1 });
    expect(JSON.parse(file.content[0]!.text)).toMatchObject({ name: "flows.md", text: "| Flujo |\n| --- |\n| 1 |" });
  });

  it("cuts long files to their start and end, and says how to open them", () => {
    const text = `START${"x".repeat(9_000)}END`;
    const cut = preview(text, 7, true);
    expect(cut.startsWith("START") && cut.endsWith("END")).toBe(true);
    expect(cut).toContain("read_file with file_id 7");
    expect(cut.length).toBeLessThan(2_200);
    const middle = "x".repeat(5_000);
    expect(preview(middle, 7, true)).toBe(middle);
    expect(preview(middle, 7, false).length).toBeLessThan(2_200);
  });
});
