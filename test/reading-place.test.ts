import { describe, expect, it, vi } from "vitest";
// Bundled at test time so the worker sandbox can read it (fs.readFileSync cannot).
import appJs from "../public/app.js?raw";
import { ADMIN, call, open, participant, send } from "./helpers";

const block = appJs.match(/\/\* reading-place-start \*\/([\s\S]*?)\/\* reading-place-end \*\//)?.[1];
if (!block) throw new Error("reading-place block missing from public/app.js");

/** The page's own code over a thread of messages 200px tall in a 600px window. */
function page(ids: number[]) {
  const saved: Record<string, string> = {};
  const thread = {
    classList: { add() {}, remove() {} },
    scrollTop: 0,
    clientHeight: 600,
    get scrollHeight() { return ids.length * 200; },
    getBoundingClientRect: () => ({ top: 0 }),
    querySelector: (selector: string) => {
      const id = /data-id="(\d+)"/.exec(selector)?.[1];
      return id ? nodes().find((n) => n.dataset.id === id) ?? null : nodes()[0] ?? null;
    },
    querySelectorAll: () => nodes(),
    scrollBy: ({ top }: { top: number }) => (thread.scrollTop += top),
  };
  const nodes = () => ids.map((id, i) => ({
    dataset: { id: String(id) },
    getBoundingClientRect: () => ({ top: i * 200 - thread.scrollTop, bottom: i * 200 + 200 - thread.scrollTop }),
  }));
  const mark = { textContent: "", hidden: true };
  const jump = { hidden: true, ariaLabel: "", title: "", classList: { remove() {}, toggle() {} } };
  const elements: Record<string, unknown> = { thread, jump, unread: { firstElementChild: mark } };
  const app = new Function("$", "document", "getComputedStyle", "matchMedia", "requestAnimationFrame", "localStorage", "stored", `
    let currentId = "c1", history = true, noOlder = true, pinned = true, jumping = 0, touchedAt = 0;
    const PLACES = "places";
    const atEnd = () => $("thread").scrollHeight - $("thread").scrollTop - $("thread").clientHeight < 80;
    const skeleton = () => {}, loadOlder = async () => {}, clearNotices = () => {};
    ${block}
    return {
      saveSpot, showMessage, goBack, hold, stick, messageNode,
      open: async (next) => { opening = next; await land(); },
      read(top) { pinned = false; held = null; $("thread").scrollTop = top; },
      end() { pinned = true; stick(); },
      paintJump, hideUnread,
      backs: () => backs.length,
    };
  `)(
    (id: string) => elements[id],
    { querySelector: () => ({ offsetHeight: 50 }) },
    () => ({ scrollMarginTop: "80px" }),
    () => ({ matches: true }),
    (run: () => void) => run(),
    { setItem: (key: string, value: string) => (saved[key] = value) },
    (key: string) => JSON.parse(saved[key] || "{}"),
  ) as {
    saveSpot(): void; showMessage(node: unknown): void; goBack(): void; stick(): void; paintJump(): void; hideUnread(): void; messageNode(id: number): unknown;
    open(next: { place?: { id: number; offset: number }; count: number; unread?: { first: number; count: number } }): Promise<void>;
    read(top: number): void; end(): void; backs(): number;
  };
  const places = () => JSON.parse(saved.places || "{}") as Record<string, { id: number; offset: number }>;
  return { app, thread, mark, jump, places };
}

const ids = Array.from({ length: 20 }, (_, i) => i + 1);

describe("where a chat opens", () => {
  it("keeps the place by message and height, and returns to it", async () => {
    const { app, thread, places } = page(ids);
    app.read(1070);
    app.saveSpot();
    expect(places().c1).toEqual({ id: 6, offset: -70 });
    const again = page([0, ...ids]); // one more message above: the pixels differ, the place does not
    await again.app.open({ place: places().c1, count: 0 });
    expect(again.thread.scrollTop).toBe(1270);
    expect(thread.scrollTop).toBe(1070);
  });

  it("forgets the place of a chat left at the end", () => {
    const { app, places } = page(ids);
    app.read(1070);
    app.saveSpot();
    app.end();
    app.saveSpot();
    expect(places()).toEqual({});
  });

  it("opens at the first unread message, with the count the list showed", async () => {
    const { app, thread, mark } = page(ids);
    await app.open({ place: { id: 2, offset: 0 }, count: 12, unread: { first: 9, count: 14 } });
    expect(thread.scrollTop).toBe(8 * 200 - 80);
    expect(mark).toEqual({ textContent: "12 mensajes nuevos", hidden: false });
  });
});

describe("the count of new messages", () => {
  it("goes away after staying at the end, not while passing it", async () => {
    vi.useFakeTimers();
    const { app, mark } = page(ids);
    await app.open({ count: 12, unread: { first: 9, count: 12 } });
    vi.advanceTimersByTime(5000);
    expect(mark.hidden).toBe(false); // still above the end
    app.end();
    app.paintJump();
    vi.advanceTimersByTime(1000);
    app.read(1000);
    app.paintJump();
    vi.advanceTimersByTime(5000);
    expect(mark.hidden).toBe(false);
    app.end();
    app.paintJump();
    vi.advanceTimersByTime(2000);
    expect(mark.hidden).toBe(true);
    vi.useRealTimers();
  });

  it("goes away at once when Owner answers", async () => {
    const { app, mark } = page(ids);
    await app.open({ count: 12, unread: { first: 9, count: 12 } });
    app.hideUnread();
    expect(mark.hidden).toBe(true);
  });
});

describe("the arrow after a jump", () => {
  it("returns one jump at a time", () => {
    vi.useFakeTimers();
    const { app, thread, jump } = page(ids);
    app.read(2000);
    app.showMessage(app.messageNode(8));
    app.showMessage(app.messageNode(2));
    expect([app.backs(), jump.hidden, jump.ariaLabel]).toEqual([2, false, "Volver a donde estabas"]);
    app.goBack();
    expect(thread.scrollTop).toBe(7 * 200 - 80);
    app.goBack();
    expect(thread.scrollTop).toBe(2000);
    expect([app.backs(), jump.ariaLabel]).toEqual([0, "Jump to latest message"]);
    vi.useRealTimers();
  });
});

describe("unread messages of Owner", () => {
  it("come with the first read, counted as the list counts them", async () => {
    const a = await participant();
    const chat = await open(a.key);
    const first = (await (await send(chat.id, a.key, "one")).json<{ message: { id: number } }>()).message.id;
    await send(chat.id, a.key, "two");
    type Read = { unread?: { first: number; count: number } };
    const listed = (await (await call("/api/chats", ADMIN)).json<{ chats: { id: string; unread?: number }[] }>()).chats.find((c) => c.id === chat.id)!.unread;
    const read = async () => (await (await call(`/api/chats/${chat.id}/messages?limit=100`, ADMIN)).json<Read>()).unread;
    expect(await read()).toEqual({ first, count: listed });
    expect(await read()).toBeUndefined();
  });
});
