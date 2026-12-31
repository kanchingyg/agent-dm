import { describe, expect, test } from "bun:test";
import { Api, describe as say } from "../src/api";
import { clean, cleanAll } from "../src/clean";
import { edit, newLine, press, rowOf, rows, typedChat, typedMention } from "../src/edit";
import { cut, fit, lineWidth, paintLine, plainText, width, wrap } from "../src/lines";
import { markdown, math } from "../src/markdown";
import type { Model } from "../src/model";
import { Session } from "../src/session";
import { THEMES } from "../src/theme";
import { mask } from "../src/ui/app";
import { KEYS } from "../src/ui/help";

const rich = { theme: THEMES.dark, mode: "dark" as const, names: ["Ana", "Ana Perez"] };

describe("control codes", () => {
  test("nothing that steers a terminal survives", () => {
    const evil = "a\x1b[31mred\x1b[0m\x1b]52;c;aGk=\x07 \x1b]8;;http://x\x1b\\link \x9b2J\x1bPq\x1b\\b\x07\x00\r\nend\u202e\x1b";
    expect(clean(evil)).toBe("ared link b\nend");
    expect(JSON.stringify(cleanAll({ messages: [{ text: evil, files: [{ name: "x\x1b[2J.md" }] }] }))).not.toMatch(/\\u001b|\\u0007|\u009b|\u202e/);
  });
  test("ordinary text, accents and emoji stay", () => {
    expect(clean("¿Qué tal, señor? 👍 ❤️ 日本\n\ttab")).toBe("¿Qué tal, señor? 👍 ❤️ 日本\n\ttab");
  });
});

describe("the key", () => {
  const key = "secret-owner-key";
  const api = (answer: () => Response | Promise<Response>) => new Api("https://dm.test/x", key, (async () => answer()) as unknown as typeof fetch);
  test("is in no error, not even one that quotes it, nor in the client itself", async () => {
    const echoed = api(() => Response.json({ error: { code: "x", message: `bad ${key}` } }, { status: 400 }));
    expect(say(await echoed.chats().catch((e) => e))).toBe("bad [key]");
    const broken = api(() => { throw new Error(`fetch failed with ${key}`); });
    expect(say(await broken.chats().catch((e) => e))).toBe("Could not reach the server.");
    expect(say(new Error(key))).not.toContain(key);
    expect(Bun.inspect(echoed) + JSON.stringify(echoed)).not.toContain(key);
  });
  test("goes only to the server it was given for", async () => {
    const seen: [string, RequestInit][] = [];
    const one = new Api("https://dm.test", key, (async (url: string, init: RequestInit) => (seen.push([url, init]), Response.json({ chats: [] }))) as unknown as typeof fetch);
    await one.chats();
    expect(seen[0]![0]).toBe("https://dm.test/api/chats");
    expect(seen[0]![1].redirect).toBe("error");
  });
});

describe("text box", () => {
  test("a list goes on, and an empty item ends it", () => {
    expect(newLine(edit("1. one")).text).toBe("1. one\n2. ");
    expect(newLine(edit("1. one\n2. ")).text).toBe("1. one\n");
    expect(newLine(edit("- a")).text).toBe("- a\n- ");
    expect(newLine(edit("plain")).text).toBe("plain\n");
  });
  test("up and down follow the rows on screen", () => {
    const text = "hello wide world\nend";
    const list = rows(text, 11);
    expect(list.map(({ from, to }) => text.slice(from, to))).toEqual(["hello wide ", "world", "end"]);
    const up = press({ text, at: text.length }, "", { upArrow: true }, 11)!;
    expect(rowOf(list, up.at)).toBe(1);
    expect(press({ text, at: 2 }, "", { upArrow: true }, 11)!.at).toBe(0);
  });
  test("backspace takes a whole emoji", () => expect(press(edit("a👨‍👩‍👧"), "", { backspace: true })!.text).toBe("a"));
  test("control keys never type", () => expect(press(edit("a"), "k", { ctrl: true })).toBeNull());
  test("Option types the signs of a Spanish keyboard, and still moves by word", () => {
    const type = (keys: string) => [...keys].reduce((box, key) => press(box, key, { meta: true }) ?? box, edit("")).text;
    expect(type("123º'ñ`+´çq")).toBe("|@#\\\\~[]{}@");
    expect(type("4589xt")).toBe("");
    expect(press(edit("one two"), "b", { meta: true })).toEqual({ text: "one two", at: 4 });
  });
  test("the @ being typed", () => {
    expect(typedMention(edit("hi @Grok B"))).toEqual({ query: "grok b", from: 3 });
    expect(typedMention(edit("mail@x"))).toBeNull();
  });
  test("the # being typed names a chat, and a heading does not", () => {
    expect(typedChat(edit("mirá #Ruta C"))).toEqual({ query: "ruta c", from: 5 });
    expect(typedChat(edit("# Title"))).toBeNull();
  });
});

describe("lines", () => {
  test("no wrapped line is wider than asked, and no word is lost", () => {
    const text = "Una línea larga con 👍👍 y unapalabraquenoentraenningúnrenglón 日本語日本語 fin";
    for (const size of [3, 8, 20]) {
      const lines = wrap([{ t: text }], size);
      expect(Math.max(...lines.map(lineWidth))).toBeLessThanOrEqual(size);
      expect(plainText(lines).replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
    }
  });
  test("a tab in a file survives editing but is never drawn as one", () => {
    expect(press({ text: "a\tb", at: 3 }, "c", {})!.text).toBe("a\tbc");
    expect(paintLine([{ t: "a\tb" }], 5)).not.toContain("\t");
    expect(plainText(markdown("a\tb", 9, rich))).toBe("a  b");
  });
  test("cut and fit", () => {
    expect(fit("abcdef", 4)).toBe("abc…");
    expect(lineWidth(cut([{ t: "abc" }, { t: "日本語" }], 5))).toBeLessThanOrEqual(5);
  });
});

describe("markdown", () => {
  const sample = "# Title\n\n- one `code` **bold**\n1. two\n\n| Topic | A much longer heading |\n|---|---|\n| x | some words that must wrap in a small window |\n\n```bash\n$ ls -la /a/very/long/path/that/does/not/fit\nerror: no\n```\nhttps://example.com/a.";
  test("fits every width", () => {
    for (const size of [110, 80, 50, 24]) for (const line of markdown(sample, size, rich)) expect(lineWidth(line)).toBeLessThanOrEqual(size);
  });
  test("code keeps its spaces, and names keep to the longest match", () => {
    expect(plainText(markdown("```\n  a  b\n```", 40, rich))).toContain("│   a  b");
    expect(markdown("@Ana Perez hi", 40, rich)[0]![0]!.t).toBe("@Ana Perez");
  });
  test("math reads as one line", () => {
    expect(math("\\frac{a+b}{2} \\le x^2")).toBe("(a+b)/2 ≤ x²");
    expect(width(math("\\unknown{x}"))).toBeGreaterThan(0);
  });
});

test("the mask at 120, 80 and 50 columns", () => {
  expect(mask(120, 1, true)).toMatchObject({ side: 26, shown: 1 });
  expect(mask(120, 1, true).turns).toBeGreaterThan(0);
  expect(mask(80, 1, true)).toEqual({ side: 0, turns: 0, from: 0, shown: 1 });
  expect(mask(50, 2, true)).toEqual({ side: 0, turns: 0, from: 0, shown: 1 });
  expect(mask(120, 2, true)).toMatchObject({ from: 0, shown: 2, turns: 0 });
});
test("only the chats that fit are shown, and always the active one", () => {
  expect([79, 80, 120, 200].map((columns) => mask(columns, 3, false).shown)).toEqual([1, 2, 3, 3]);
  expect(mask(20, 3, false, 2)).toMatchObject({ from: 2, shown: 1 });
  expect([0, 1, 2, 3, 4].map((active) => mask(80, 5, false, active).from)).toEqual([0, 0, 2, 2, 3]);
});

test("the README lists the same keys as the app", async () => {
  const readme = await Bun.file(`${import.meta.dir}/../README.md`).text();
  for (const [key, does] of KEYS.flatMap(([, keys]) => keys)) expect(readme).toContain(`| ${key} | ${does.replaceAll("|", "\\|")} |`);
});

test("End returns from each jump to a message before it goes to the newest", async () => {
  const session = new Session({ prefs: { drafts: {} }, changed() {} } as unknown as Model, "c1");
  session.loaded = true;
  session.messages = [1, 2, 3].map((id) => ({ id }) as Session["messages"][number]);
  session.top = { id: 3, line: 4 };
  await session.reveal(2);
  await session.reveal(1);
  session.toEnd();
  expect(session.top as unknown).toEqual({ id: 2, line: 0 });
  session.toEnd();
  expect(session.top as unknown).toEqual({ id: 3, line: 4 });
  session.toEnd();
  expect(session.top).toBeNull();
});
