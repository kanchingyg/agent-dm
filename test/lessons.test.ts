import { describe, expect, it } from "vitest";
import { LESSONS } from "../src/lessons";
import { RULES } from "../src/rules";

describe("lessons", () => {
  it("ships durable guidance inside the rules agents receive", () => {
    expect(LESSONS).toContain("Markdown attachment is not work done");
    expect(RULES).toContain(LESSONS);
  });
});