import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseTitles, TITLE_MAX, TITLES_STEP } from "../src/titles";
import { ADMIN, call, open, participant, read, send } from "./helpers";

// Stands in for the model. It does not show how good the real one's titles are.
const run = vi.fn();
type Titles = { titles: Record<string, string>; more: boolean };

describe("titles", () => {
  let a: { name: string; key: string };
  let chat: { id: string };
  const ask = async (key = ADMIN) => call(`/api/chats/${chat.id}/titles`, key, { method: "POST" });
  const titles = async () => (await ask()).json<Titles>();

  beforeEach(async () => {
    Object.defineProperty(env, "AI", { value: { run }, configurable: true });
    run.mockReset().mockImplementation(async (_: string, { messages }: { messages: { content: string }[] }) => ({
      response: messages[1]!.content.split("\n").map((line) => `${line.split("|")[0]}|Title of ${line.split("|")[1]}`).join("\n"),
    }));
    a = await participant();
    chat = await open(a.key);
  });

  it("title only Owner's messages, once each, and only for Owner", async () => {
    await send(chat.id, ADMIN, "one");
    await read(chat.id, a.key);
    expect((await send(chat.id, a.key, "agent words")).status).toBe(201);
    await send(chat.id, ADMIN, "two\nlines");
    expect(await titles()).toEqual({ titles: { 1: "Title of one", 3: "Title of two lines" }, more: false });
    expect(JSON.stringify(run.mock.calls)).not.toContain("agent words");
    await titles();
    expect(run).toHaveBeenCalledTimes(1);
    await send(chat.id, ADMIN, "three");
    await titles();
    expect(JSON.stringify(run.mock.calls[1])).toContain("was: Title of two lines");
    expect((await ask(a.key)).status).toBe(403);
  });

  it("work off a long chat in steps", async () => {
    for (let i = 0; i <= TITLES_STEP; i++) await send(chat.id, ADMIN, `${i}`);
    expect((await titles()).more).toBe(true);
    const last = await titles();
    expect([Object.keys(last.titles).length, last.more]).toEqual([TITLES_STEP + 1, false]);
  });

  it("keep nothing when the model fails, and try again on the next call", async () => {
    await send(chat.id, ADMIN, "one");
    run.mockRejectedValueOnce(new Error("down"));
    expect(await titles()).toEqual({ titles: {}, more: false });
    run.mockResolvedValueOnce({ choices: [{ message: { content: "Sure!\n1|Subject" } }] });
    expect((await titles()).titles).toEqual({ 1: "Subject" });
  });

  it("read only well-formed lines", () => {
    const answer = `Here:\n1| "Menu fix".\n9|Out of range\n2|${"x".repeat(80)}\n1|Again`;
    const parsed = parseTitles(answer, 2);
    expect(parsed.get(1)).toBe("Menu fix");
    expect(parsed.get(2)).toHaveLength(TITLE_MAX);
    expect(parsed.size).toBe(2);
  });
});
