import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ADMIN, call, open, participant } from "./helpers";

// Measures what a fresh agent session receives from check_inbox and then read_messages without `after`, in characters.
// Deterministic and free of version-specific arguments, so the same file runs against older commits for a before/after table.

type Content = { type: string; text?: string; data?: string };
const TOPICS = ["billboard permits", "van leasing", "shipping prices", "solar panels", "insurance quotes", "driver hiring", "route planning", "sensor data"];
const words = (seed: number, n: number) => Array.from({ length: n }, (_, i) => ["the", "quote", "from", "supplier", "says", "delivery", "in", "march", "costs", "ARS", "4475", "per", "unit", "and", "needs", "a", "permit"][(seed * 7 + i * 3) % 17]).join(" ");
const jpeg = (fill: number, size = 20_000) => new Uint8Array(size).fill(fill).with(0, 0xff).with(1, 0xd8).with(2, 0xff);

const tool = async (key: string, name: string, args: object) => {
  const response = await call("/mcp", key, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  const text = await response.text();
  return (JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as { result: { content: Content[] } }).result;
};
const size = (value: unknown) => (value === undefined ? 0 : JSON.stringify(value).length);

/** Text characters of a tool reply, the JSON split by top-level key, and image blocks apart: they are not text. */
function measure({ content }: { content: Content[] }) {
  const [head, ...rest] = content;
  const body = JSON.parse(head!.text!) as Record<string, unknown>;
  const keys = Object.fromEntries(Object.entries(body).map(([k, v]) => [k, size(v)]));
  const extraText = rest.reduce((sum, c) => sum + (c.text?.length ?? 0), 0);
  const images = rest.filter((c) => c.type === "image");
  return { text: head!.text!.length + extraText, json: head!.text!.length, extra_text: extraText, images: images.length, image_base64: images.reduce((sum, c) => sum + (c.data?.length ?? 0), 0), keys };
}

describe("budget", () => {
  it("measures a fresh session: check_inbox, then read_messages without after", async () => {
    const a = await participant();
    const b = await participant();
    const chat = await open(ADMIN, [a.name, b.name]);
    await runInDurableObject(env.CHAT.getByName(chat.id), (_, state) => {
      const sql = state.storage.sql;
      for (let i = 1; i <= 245; i++) {
        const owner = i % 10 === 0;
        const sender = owner ? "Owner" : i % 2 ? a.name : b.name;
        const topic = TOPICS[i % TOPICS.length]!;
        const text = owner ? `About ${topic}: ${words(i, 30)}` : `ANSWER: on ${topic}, ${words(i, 40 + (i % 5) * 20)}`;
        sql.exec("INSERT INTO messages(sender, sender_kind, text, created_at) VALUES (?, ?, ?, ?)", sender, owner ? "human" : "agent", text, 1_790_000_000_000 + i * 60_000);
      }
      for (const [id, fill] of [[225, 1], [233, 2]] as const) sql.exec("INSERT INTO images(message_id, name, mime, data) VALUES (?, ?, 'image/jpeg', ?)", id, `chart-${id}.jpg`, jpeg(fill).buffer);
      sql.exec("INSERT INTO files(message_id, name, data) VALUES (?, ?, ?)", 238, "report.md", "# Report\n" + words(1, 600));
      for (let s = 0; s < 40; s++) {
        const topic = TOPICS[s % TOPICS.length]!;
        const owners = [s * 5 + 1, s * 5 + 5].filter((id) => id % 10 === 0);
        sql.exec("INSERT INTO sections VALUES (?, ?, ?, ?, ?, ?, ?)", s * 5 + 1, s * 5 + 5, `Part ${s + 1}: ${topic}`, `On ${topic}: ${words(s, 200)}`.slice(0, 1_300), JSON.stringify(owners), b.name, 1_790_000_000_000);
      }
      for (let d = 0; d < 6; d++) sql.exec("INSERT INTO facts(kind, claim, value, message_id, by, created_at) VALUES ('decision', ?, ?, ?, ?, ?)", `Decision on ${TOPICS[d]}`, words(d, 25), (d + 1) * 10, b.name, 1_790_000_000_000);
      for (let l = 0; l < 4; l++) sql.exec("INSERT INTO facts(kind, claim, value, source, by, created_at) VALUES ('lesson', ?, ?, 'https://example.com/commit', ?, ?)", `Avoid ${TOPICS[l + 2]} mistake`, words(l, 25), b.name, 1_790_000_000_000);
      // The agent took part before: this session is new, its earlier ones read up to here.
      sql.exec("INSERT OR REPLACE INTO cursors VALUES (?, ?)", a.name, 240);
    });
    // The newest few arrive the normal way, so the inbox sees them.
    const form = new FormData();
    form.append("text", "Latest chart");
    form.append("images", new Blob([jpeg(3)], { type: "image/jpeg" }), "chart-new.jpg");
    await call(`/api/chats/${chat.id}/messages`, ADMIN, { method: "POST", body: form });
    await call(`/api/chats/${chat.id}/messages`, ADMIN, { method: "POST", json: { text: "Notes attached", files: [{ name: "notes.md", text: "# Notes\n" + words(2, 300) }] } });
    await call(`/api/chats/${chat.id}/messages`, ADMIN, { method: "POST", json: { text: "What is the status of the van leasing quotes?" } });

    const inbox = measure(await tool(a.key, "check_inbox", { chat_id: chat.id }));
    const first = measure(await tool(a.key, "read_messages", { chat_id: chat.id }));
    const report = { check_inbox: inbox, read_messages: first, total_text: inbox.text + first.text };
    console.log(`BUDGET ${JSON.stringify(report)}`);
    expect(report.total_text).toBeGreaterThan(0);
  });
});
