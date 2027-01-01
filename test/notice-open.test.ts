import { expect, it, vi } from "vitest";
import sw from "../public/sw.js?raw";
import app from "../public/app.js?raw";

it("falls back to openWindow when focus rejects, so a TWA tap still enters the app", () => {
  const start = sw.indexOf('self.addEventListener("notificationclick"');
  const click = sw.slice(start, sw.indexOf("});", sw.indexOf("app.postMessage({ chat, message })")) + 3);
  expect(click).toContain("try {\n      await app.focus();");
  expect(click).toContain("return clients.openWindow(url)");
  expect(click).toContain("app.navigate(url)");
  expect(click.indexOf("await app.focus()")).toBeLessThan(click.indexOf("app.postMessage({ chat, message })"));
});

it("defers opening a chat from a notification until the page is visible", () => {
  expect(app).toContain("Wait until visible: openChat/reveal on a hidden Android tab");
  expect(app).toContain('document.addEventListener("visibilitychange", once)');
  expect(app).toContain("if (!document.hidden) { refreshChats(); clearNotices(); }");
});

it("does not load KaTeX for prose $$…$$, which was freezing Android on first paint", () => {
  expect(app).toContain("pull a ~270KB parser onto the main thread");
  expect(app).toContain('className: display ? "math-plain block" : "math-plain"');
  expect(app).toContain("ResizeObserver on the message already sticks");
});

it("takes away the notifications of messages read in the open chat, and only those", async () => {
  const block = app.match(/\/\* clear-notices-start \*\/([\s\S]*?)\/\* clear-notices-end \*\//)![1];
  const run = async (hidden: boolean, atEnd: boolean) => {
    const notices = [
      { chat: "c1", message: 4 },
      { chat: "c1", message: 5 },
      { chat: "c1", message: 6 }, // not loaded yet
      { chat: "c2", message: 3 },
      { chat: "c1", message: 4, failed: true }, // holds an answer that was not sent
      undefined, // the test notification
    ].map((data) => ({ data, close: vi.fn() }));
    const navigator = { serviceWorker: { getRegistration: async () => ({ getNotifications: async () => notices }) } };
    const now = (work: () => Promise<void>) => work();
    await new Function("document", "navigator", "atEnd", "setTimeout", `
      const currentId = "c1", history = true, opening = null, lastId = 5;
      ${block}
      clearNotices();
      return clearing;
    `)({ hidden }, navigator, () => atEnd, now);
    return notices.map((notice) => notice.close.mock.calls.length);
  };
  expect(await run(false, true)).toEqual([1, 1, 0, 0, 0, 0]);
  expect(await run(true, true)).toEqual([0, 0, 0, 0, 0, 0]);
  expect(await run(false, false)).toEqual([0, 0, 0, 0, 0, 0]);
});
