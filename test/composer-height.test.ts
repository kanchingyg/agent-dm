import { describe, expect, it } from "vitest";
import { COMPOSER_MAX_PX, composerBoxHeight, composerScrolls } from "../src/composer-height";

describe("composer height cap", () => {
  it("caps at 200px", () => {
    expect(composerBoxHeight(400)).toBe(COMPOSER_MAX_PX);
    expect(composerScrolls(400)).toBe(true);
  });
  it("shrinks for short text", () => {
    expect(composerBoxHeight(48)).toBe(50);
    expect(composerScrolls(48)).toBe(false);
  });
});