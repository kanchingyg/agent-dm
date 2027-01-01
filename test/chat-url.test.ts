import { expect, it } from "vitest";
import appJs from "../public/app.js?raw";

it("addresses a chat itself when there is no tail, as Make leader does", () => {
  const line = /const chatUrl = (.*);/.exec(appJs)![1]!;
  // The worker sandbox has no eval, so the default is read from the source.
  expect(line).toContain('tail = ""');
});
