import { expect, it } from "vitest";
import html from "../public/index.html?raw";
import { RULES } from "../src/rules";

it("body links use --link, not brand --mark, so they stay visible on dark Grok bubbles", () => {
  expect(html).toMatch(/\.muted a,\.body a\{color:var\(--link\)/);
  expect(html).toContain(".msg[data-brand] .body a{color:var(--link)}");
  expect(html).toContain(':root[data-theme="dark"] [data-brand="grok"]{--bubble:#202023;--ink:#f4f4f5;--link:#7aa7ff}');
  expect(html).not.toMatch(/\.body a\{[^}]*color:var\(--mark\)/);
});

it("report rules forbid wrapping plain words in $$…$$", () => {
  expect(RULES).toContain("Use $$…$$ only for real numbers or math");
  expect(RULES).toContain("never for plain words");
  expect(RULES).not.toContain("Put the one key result in $$");
});
