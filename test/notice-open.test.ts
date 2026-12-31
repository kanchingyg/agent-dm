import { expect, it } from "vitest";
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
  expect(app).toContain("document.hidden || refreshChats()");
});

it("does not load KaTeX for prose $$…$$, which was freezing Android on first paint", () => {
  expect(app).toContain("pull a ~270KB parser onto the main thread");
  expect(app).toContain('className: display ? "math-plain block" : "math-plain"');
  expect(app).toContain("ResizeObserver on the message already sticks");
});
