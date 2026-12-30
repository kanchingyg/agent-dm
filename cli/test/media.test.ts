import { afterAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "ink-testing-library";
import { createElement } from "react";
import { Api } from "../src/api";
import { decodeJpeg, decodePng, drawMarks, encodeJpeg, encodeSmall, preview, type Raster, scale, within } from "../src/draw";
import { edit } from "../src/edit";
import { lineWidth, plainText } from "../src/lines";
import { attach, imageFile, keepShot, pathsIn, removeShot, windowsPaths } from "../src/mac/media";
import { dictating, speak, toggleDictation } from "../src/mac/voice";
import { Model } from "../src/model";
import { openImage, openShot } from "../src/screens/image";
import { loadPrefs, shotsDir } from "../src/store";
import { askVoiceKey, checkKey } from "../src/screens/voice";
import { ModelProvider } from "../src/ui/kit";

const hasConvert = (() => {
  try {
    return Bun.spawnSync(["convert", "-version"]).exitCode === 0;
  } catch {
    return false;
  }
})();

const dir = mkdtempSync(join(tmpdir(), "agentdm-test-"));
const oldHome = process.env.AGENTDM_HOME;
const oldPath = process.env.PATH;
beforeEach(() => void (process.env.AGENTDM_HOME = join(dir, "home")));
afterAll(() => {
  if (oldHome === undefined) delete process.env.AGENTDM_HOME;
  else process.env.AGENTDM_HOME = oldHome;
  rmSync(dir, { recursive: true, force: true });
});

const plain = (width: number, height: number, color = [40, 90, 160]): Raster => ({ width, height, data: Uint8Array.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 255 : color[i % 4]!)) });
const at = ({ width, data }: Raster, x: number, y: number) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];
const near = (a: number[], b: number[]) => a.every((value, i) => Math.abs(value - b[i]!) < 12);
const make = async (...args: string[]) => {
  const path = args.at(-1)!;
  expect(await Bun.spawn(["convert", ...args]).exited).toBe(0);
  return path;
};
const needsConvert = hasConvert ? test : test.skip;
const answer = { voice: () => Response.json({ on: true }), transcribe: () => Response.json({ text: "hello there" }) };
const fake = (async (url: string) => {
  if (url.endsWith("/voice")) return answer.voice();
  if (url.endsWith("/transcribe")) return answer.transcribe();
  return new Response(encodeJpeg(plain(60, 40), 0.9) as Uint8Array<ArrayBuffer>);
}) as unknown as typeof fetch;
const start = () => new Model(new Api("http://x.test", "test-key", fake), { ...loadPrefs(), drafts: {}, theme: "dark" });

test("a paste of only files gives their paths", () => {
  const [a, b, c] = ["My File (1).png", "it's.md", "Screenshot 3.04\u202fPM.png"].map((name) => join(dir, name)) as [string, string, string];
  for (const path of [a, b, c]) writeFileSync(path, "x");
  expect(pathsIn(`${a.replace(/[ ()]/g, "\\$&")} ${b.replace("'", "\\'")} `)).toEqual([a, b]);
  expect(pathsIn(`'${a}' "${b}"`)).toEqual([a, b]);
  expect(pathsIn(a)).toEqual([a]);
  expect(pathsIn(`${a}\n${b}`)).toEqual([a, b]);
  expect(pathsIn(c.replace(/ /g, "\\ "))).toEqual([c]);
  expect(pathsIn(Bun.pathToFileURL(a).href)).toEqual([a]);
  for (const text of ["hello", "", dir, `${b} please read`, `look at ${b}`, "/help", "file://%zz", `'${a}`, "/x\0y"]) expect(pathsIn(text)).toBeNull();
  const own = join(homedir(), `.agentdm-test-${process.pid}`);
  writeFileSync(own, "x");
  expect(pathsIn(`~/.agentdm-test-${process.pid}`)).toEqual([own]);
  rmSync(own);
});

needsConvert("PNG of every kind decodes, over white — needs ImageMagick convert", async () => {
  for (const kind of ["PNG32", "PNG24", "PNG8", "PNG48", "PNG64"]) {
    await make("-size", "33x20", "gradient:red-blue", `${kind}:${join(dir, "kind.png")}`);
    const image = decodePng(await Bun.file(join(dir, "kind.png")).bytes());
    expect([image.width, image.height]).toEqual([33, 20]);
    expect(near(at(image, 5, 0), [255, 0, 0]) && near(at(image, 5, 19), [0, 0, 255])).toBe(true);
  }
  const gray = await make("-size", "9x9", "xc:white", "-fill", "black", "-draw", "rectangle 0,0 3,8", "-monochrome", join(dir, "gray.png"));
  expect(at(decodePng(await Bun.file(gray).bytes()), 1, 4)).toEqual([0, 0, 0]);
  expect(at(decodePng(await Bun.file(gray).bytes()), 8, 4)).toEqual([255, 255, 255]);
  await make("-size", "8x8", "xc:none", `PNG32:${join(dir, "clear.png")}`);
  expect(at(decodePng(await Bun.file(join(dir, "clear.png")).bytes()), 3, 3)).toEqual([255, 255, 255]);
});

needsConvert("a turned photo stands upright, like ImageMagick does it — needs ImageMagick convert", async () => {
  for (let how = 1; how <= 8; how++) {
    const image = { ...plain(32, 16, [250, 250, 250]) };
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) image.data.set([200, 0, 0], (y * 32 + x) * 4);
    const raw = encodeJpeg(image, 0.95);
    const exif = [0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, how, 0, 0, 0, 0, 0, 0];
    const path = join(dir, `turn${how}.jpg`);
    writeFileSync(path, Uint8Array.from([0xff, 0xd8, ...exif, ...raw.subarray(2)]));
    const right = decodePng(await Bun.file(await make(path, "-auto-orient", join(dir, "right.png"))).bytes());
    const mine = decodeJpeg(await Bun.file(path).bytes());
    expect([mine.width, mine.height]).toEqual([right.width, right.height]);
    for (const [x, y] of [[4, 4], [mine.width - 4, 4], [4, mine.height - 4], [mine.width - 4, mine.height - 4]] as const) expect(near(at(mine, x, y), at(right, x, y))).toBe(true);
  }
});

test("scaling averages and keeps proportions", () => {
  const checks = plain(4, 2);
  for (let i = 0; i < 8; i++) checks.data.set((i + (i >> 2)) % 2 ? [255, 255, 255] : [0, 0, 0], i * 4);
  expect(at(scale(checks, 2, 1), 1, 0)).toEqual([128, 128, 128]);
  const small = within(plain(200, 100), 50, 50);
  expect([small.width, small.height]).toEqual([50, 25]);
  expect(at(small, 49, 24)).toEqual([40, 90, 160]);
  expect(within(plain(10, 10), 50, 50).width).toBe(10);
});

test("marks: a red circle with a white number and ring, and a box", () => {
  const image = plain(400, 300);
  const marked = drawMarks(image, [{ n: 1, x: 200, y: 150, note: "" }, { n: 12, x: 300, y: 280, x2: 350, y2: 200, note: "" }]);
  expect(at(marked, 192, 150)).toEqual([217, 45, 32]);
  expect(at(marked, 200, 150)).toEqual([255, 255, 255]);
  expect(at(marked, 200, 138)).toEqual([255, 255, 255]);
  expect(at(marked, 350, 250)).toEqual([217, 45, 32]);
  expect(at(marked, 325, 240)).toEqual([40, 90, 160]);
  expect(at(image, 200, 150)).toEqual([40, 90, 160]);
});

test("a preview fits, and says the numbers as text", () => {
  const lines = preview(plain(20, 11), { width: 200, height: 110 }, [{ n: 3, x: 0, y: 0, note: "" }], { x: 200, y: 110 });
  expect(lines.length).toBe(6);
  expect(lines.every((line) => lineWidth(line) === 20)).toBe(true);
  expect(plainText(lines)).toStartWith(" 3 ▀");
  expect(plainText(lines)).toEndWith("─┼─");
});

test("noise still ends up small enough to send", () => {
  const noise = plain(1568, 1568);
  for (let i = 0, seed = 1; i < noise.data.length; i++) if (i % 4 !== 3) noise.data[i] = (seed = (seed * 48271) % 2147483647) & 255;
  expect(encodeSmall(noise, [[1568, 0.82], [1568, 0.65], [1200, 0.6], [900, 0.5]]).length).toBeLessThan(600_000);
}, 30_000);

needsConvert("attaching keeps the web app's limits and says why — needs ImageMagick convert", async () => {
  const model = start();
  const { session } = model;
  const big = await make("-size", "3000x1000", "gradient:red-blue", join(dir, "big.png"));
  const note = join(dir, "a.md");
  writeFileSync(note, "# Hi");
  await attach(session, [big, note]);
  expect(model.status.text).toBe("");
  expect(session.notes).toEqual([{ name: "a.md", text: "# Hi" }]);
  const saved = await Bun.file(session.shots[0]!.path).bytes();
  expect(decodeJpeg(saved).width).toBe(1568);
  expect(statSync(session.shots[0]!.path).mode & 0o777).toBe(0o600);
  expect(model.prefs.drafts[""]!.shots!.length).toBe(1);

  const long = join(dir, "long.md");
  writeFileSync(long, "x".repeat(80_001));
  await attach(session, [long]);
  expect(model.status.text).toBe("long.md is too long.");
  const broken = join(dir, "broken.png");
  writeFileSync(broken, "no");
  await attach(session, [broken]);
  expect(model.status.text).toBe("Could not read broken.png.");
  await attach(session, [join(dir, "x.zip")]);
  expect(model.status.text).toBe("Only images and Markdown files can be added.");
  await attach(session, [note, note, note]);
  expect(session.notes.length).toBe(3);
  expect(model.status.text).toBe("Up to 3 Markdown files per message.");
  await attach(session, Array(6).fill(join(dir, "gray.png")));
  expect(session.shots.length).toBe(3);
  expect(model.status.text).toBe("Up to 3 images per message.");
  for (const shot of session.shots) removeShot(session, shot);
  expect(readdirSync(shotsDir())).toEqual([]);
  model.stop();
});

const tick = () => Bun.sleep(60);
const show = (model: Model) => {
  const view = render(createElement(ModelProvider, { value: model, children: model.screens.at(-1) }));
  return { ...view, press: async (...keys: string[]) => { for (const key of keys) { view.stdin.write(key); await tick(); } } };
};

test("marking an image writes its notes, and marking it again replaces them", async () => {
  const model = start();
  const { session } = model;
  const path = keepShot(encodeJpeg(plain(300, 200), 0.9));
  session.shots = [{ name: "other", path: "/none", marks: [{ n: 1, x: 1, y: 1, note: "" }] }, { name: "a", path }];
  session.box = edit("Look");
  openShot(session, session.shots[1]!);
  let view = show(model);
  await tick();
  await view.press("\r");
  for (const key of "top") view.stdin.write(key); // faster than the screen draws
  await view.press("\r", "b", "J", "L", "b", "\r", "s");
  view.unmount();
  let shot = session.shots[1]!;
  expect(shot.marks!.map(({ n, note, x2 }) => [n, note, x2 !== undefined])).toEqual([[2, "top", false], [3, "", true]]);
  expect(session.box.text).toBe("Look\n2: top");
  expect(shot.base).toBe(path);
  expect(model.screens.length).toBe(0);

  const before = shot.path;
  openShot(session, shot);
  view = show(model);
  await tick();
  await view.press("\t", "!", "\r", "s");
  view.unmount();
  expect(session.box.text).toBe("Look\n2: top!");
  expect(existsSync(before)).toBe(false);

  openShot(session, session.shots[1]!);
  view = show(model);
  await tick();
  await view.press("u", "u", "s");
  view.unmount();
  shot = session.shots[1]!;
  expect(shot).toEqual({ name: "a", path });
  removeShot(session, shot);
  expect(existsSync(path)).toBe(false);
  model.stop();
});

test("a sent image is downloaded once and shown", async () => {
  const model = start();
  const path = await imageFile(model, "chat", 7);
  expect(await imageFile(model, "chat", 7)).toBe(path);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  const shot = (id: number): { id: number; name: string; mime: string; size: number } => ({ id, name: `${id}.jpg`, mime: "image/jpeg", size: 100 });
  openImage(model, "chat", [shot(7), shot(8)]);
  const view = show(model);
  await tick();
  await view.press("\x1b[C");
  expect(view.lastFrame()).toContain("Image 2 of 2");
  expect(view.lastFrame()).toContain("▀");
  view.unmount();
  model.stop();
});

test("speech joins the text at the caret", () => {
  expect(speak({ text: "one three", at: 3 }, "two")).toEqual({ text: "one two three", at: 7 });
  expect(speak(edit(""), "two")).toEqual({ text: "two", at: 3 });
  expect(speak({ text: "three", at: 0 }, "two")).toEqual({ text: "two three", at: 3 });
});

test.skipIf(process.platform === "darwin")("dictation writes into the box, and the recording is gone", async () => {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(dir, "log");
  // Stands in for `rec`: writes some sound, then waits to be stopped.
  writeFileSync(join(bin, "rec"), `#!/bin/sh\necho "$6" > ${log}\nhead -c 5000 /dev/zero > "$6"\ntrap 'exit 0' INT\nwhile :; do sleep 0.05; done\n`);
  chmodSync(join(bin, "rec"), 0o755);
  process.env.PATH = `${bin}:${oldPath}`;
  try {
    const model = start();
    const { session } = model;
    session.box = edit("Say");
    await toggleDictation(session);
    expect(dictating()).toBe(true);
    await Bun.sleep(200);
    await toggleDictation(session);
    expect(dictating()).toBe(false);
    expect(session.box.text).toBe("Say hello there");
    expect(existsSync((await Bun.file(log).text()).trim())).toBe(false);

    await toggleDictation(session);
    await Bun.sleep(200);
    model.open("other");
    await toggleDictation(model.session);
    expect(model.session.box.text).toBe("");
    expect(session.box.text).toBe("Say hello there");

    answer.voice = () => Response.json({ on: false });
    await toggleDictation(model.session);
    expect(model.screens.length).toBe(1);
    expect(dictating()).toBe(false);
    model.stop();
  } finally {
    process.env.PATH = oldPath;
  }
});

test("the key box checks a paste, keeps it hidden, and goes on by itself", async () => {
  expect(checkKey("xai-abc")!.text).toContain("Groq, with a q");
  expect(checkKey("gsk_short")!.ok).toBe(false);
  expect(checkKey(` gsk_${"a".repeat(30)} `)!.ok).toBe(true);
  expect(checkKey("")).toBeNull();

  const model = start();
  let ran = 0;
  askVoiceKey(model, { why: "Groq refused that key.", then: { label: "Save and start talking", run: () => ran++ } });
  const view = render(createElement(ModelProvider, { value: model, children: model.screens.at(-1) }));
  await Bun.sleep(300);
  const key = `gsk_${"a".repeat(30)}`;
  view.stdin.write(key);
  await Bun.sleep(100);
  expect(view.lastFrame()).toContain("✓ Groq key");
  expect(view.lastFrame()).not.toContain(key);
  view.stdin.write("\r");
  await Bun.sleep(100);
  expect(ran).toBe(1);
  expect(model.screens.length).toBe(0);
  view.unmount();
  model.stop();
});

test("on Windows, dragged files keep their backslashes", () => {
  const there = (path: string) => ["C:\\a\\one.png", "C:\\My Files\\two.md"].includes(path);
  expect(windowsPaths('"C:\\My Files\\two.md"', there)).toEqual(["C:\\My Files\\two.md"]);
  expect(windowsPaths("C:\\My Files\\two.md", there)).toEqual(["C:\\My Files\\two.md"]);
  expect(windowsPaths('C:\\a\\one.png "C:\\My Files\\two.md"', there)).toEqual(["C:\\a\\one.png", "C:\\My Files\\two.md"]);
  for (const text of ["hello", "", "C:\\a\\one.png please", "/a/one.png"]) expect(windowsPaths(text, there)).toBeNull();
});
