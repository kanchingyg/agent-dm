import { describe, expect, it } from "vitest";
import { composerBoxHeight, composerMaxPx, composerScrolls } from "../src/composer-height";

describe("composerMaxPx", () => {
  it("caps mobile at 40vh and three lines of height", () => {
    expect(composerMaxPx(800, true)).toBe(66);
  });
  it("uses desktop cap on wide viewports", () => {
    expect(composerMaxPx(900, false)).toBe(66);
  });
});

describe("composer box height", () => {
  const max = composerMaxPx(800, true);
  it("scrolls when content exceeds max", () => {
    expect(composerBoxHeight(400, 2, max)).toBe(max);
    expect(composerScrolls(400, 2, max)).toBe(true);
  });
});