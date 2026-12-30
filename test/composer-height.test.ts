import { describe, expect, it } from "vitest";
import { composerBoxHeight, composerMaxPx, composerScrolls } from "../src/composer-height";

describe("composerMaxPx", () => {
  it("caps mobile at 40vh and two whole lines", () => {
    expect(composerMaxPx(800, true)).toBe(64);
  });
  it("uses desktop cap on wide viewports", () => {
    expect(composerMaxPx(900, false)).toBe(70);
  });
});

describe("composer box height", () => {
  const max = composerMaxPx(800, true);
  it("scrolls when content exceeds max", () => {
    expect(composerBoxHeight(400, 0, max)).toBe(max);
    expect(composerScrolls(400, 0, max)).toBe(true);
  });
});