import { describe, expect, it } from "vitest";
import appJs from "../public/app.js?raw";

/** The page's own link helpers, without the rest of the app. */
function page() {
  const el = (tag: string, props: Record<string, string> = {}) => ({ tag, ...props });
  return new Function(
    "el",
    `
    ${appJs.match(/function sourceLink[\s\S]*?^}/m)![0]}
    ${appJs.match(/function linkify[\s\S]*?^}/m)![0]}
    return { sourceLink, linkify };
  `,
  )(el) as {
    sourceLink(href: string): { tag: string; textContent?: string } | null;
    linkify(text: string): unknown[];
  };
}

describe("report links in messages", () => {
  it("shortens commit, compare and build URLs", () => {
    const { sourceLink } = page();
    expect(sourceLink("https://github.com/kanchingyg/agent-dm/commit/4d25d7d7ac5970de")?.textContent).toBe("4d25d7d");
    expect(sourceLink("https://github.com/kanchingyg/agent-dm/compare/0481679...4d25d7d")?.textContent).toBe("0481679…4d25d7d");
    expect(sourceLink("https://github.com/kanchingyg/agent-dm/runs/164173708092")?.textContent).toBe("build");
  });

  it("turns a bare URL into a link and leaves trailing punctuation outside", () => {
    const { linkify } = page();
    const parts = linkify("see https://github.com/kanchingyg/agent-dm/commit/abc1234.");
    expect(parts).toContain(".");
    expect(parts.some((p) => typeof p === "object" && (p as { textContent?: string }).textContent === "abc1234")).toBe(true);
  });
});

it("names an agent's session instead of its site", () => {
  const { sourceLink } = page();
  expect(sourceLink("https://cursor.com/agents/bc-1")?.textContent).toBe("Cursor session");
  expect(sourceLink("https://claude.ai/code/session_1")?.textContent).toBe("Claude session");
  expect(sourceLink("https://www.cursor.com/blog")?.textContent).toBe("cursor.com");
});

it("works on a WebKit without URL.canParse", () => {
  const { canParse } = URL;
  URL.canParse = undefined as never;
  try {
    expect(page().sourceLink("https://github.com/x")?.textContent).toBe("github.com");
    expect(page().sourceLink("https://")).toBeNull();
  } finally {
    URL.canParse = canParse;
  }
});
