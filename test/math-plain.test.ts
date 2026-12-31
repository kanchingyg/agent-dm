import { describe, expect, it } from "vitest";
import appJs from "../public/app.js?raw";

/** The page's own math helpers, without the rest of the app. */
function page() {
  const el = (tag: string, props: Record<string, string> = {}) => ({ tag, ...props });
  const preview = () => ({ tag: "preview" });
  return new Function(
    "el",
    "preview",
    "katex",
    `
    const LATEX_MARK = /\\\\[a-zA-Z]+|[^\\s\\p{L}\\p{N}.,;:!?+\\-()[\\]=%]/u;
    const isLatexMath = (tex) => LATEX_MARK.test(tex);
    let katexReady;
    const loadKatex = () => (katexReady ||= Promise.resolve());
    ${appJs.match(/function math\([\s\S]*?^}/m)![0]}
    return { isLatexMath, math, loadKatex: () => katexReady };
  `,
  )(el, preview, { render() { throw new Error("katex must not run for prose"); } }) as {
    isLatexMath(tex: string): boolean;
    math(source: string, tex: string, display?: boolean): { tag: string; className?: string; textContent?: string };
    loadKatex(): Promise<unknown> | undefined;
  };
}

describe("$$…$$ prose vs math", () => {
  it("keeps spaces and skips KaTeX for plain words like en main", () => {
    const { isLatexMath, math, loadKatex } = page();
    expect(isLatexMath("en main")).toBe(false);
    expect(math("$$en main$$", "en main")).toMatchObject({ tag: "strong", className: "math-plain", textContent: "en main" });
    expect(loadKatex()).toBeUndefined();
  });

  it("still treats real math as KaTeX", () => {
    const { isLatexMath, math } = page();
    expect(isLatexMath("x^2")).toBe(true);
    expect(isLatexMath("\\frac{1}{2}")).toBe(true);
    expect(math("$$x^2$$", "x^2").className).toContain("math");
    expect(math("$$x^2$$", "x^2").tag).toBe("span");
  });
});
