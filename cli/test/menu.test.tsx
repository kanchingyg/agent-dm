import { expect, test } from "bun:test";
import { openActionMenu, menuLines, openReactMenu } from "../src/ui/actions";
import { edit } from "../src/edit";
import { Model } from "../src/model";
import type { Message } from "../src/types";

const message: Message = { id: 2, sender: "Duet", sender_kind: "agent", text: "Hello", created_at: "2026-01-01T00:00:00Z" };

function session() {
  const api = { chats: async () => [], messages: async () => ({ messages: [message], last_id: 2 }) } as never;
  const model = new Model(api, { enterSends: true, alerts: false, sidebar: true, motion: false, mouse: false, drafts: {} });
  const pane = model.open("c1");
  pane.messages = [message];
  pane.selected = 2;
  return pane;
}

test("inline action menu lists actions on the selected message", () => {
  const pane = session();
  openActionMenu(pane, 2);
  const lines = menuLines(pane, message, 40).flatMap((line) => line.map((seg) => seg.t)).join("");
  expect(lines).toContain("Actions");
  expect(lines).toContain("Reply");
  expect(lines).toContain("React");
});

test("react submenu stays inline", () => {
  const pane = session();
  openReactMenu(pane, 2);
  const lines = menuLines(pane, message, 40).flatMap((line) => line.map((seg) => seg.t)).join("");
  expect(lines).toContain("React");
  expect(lines).toContain("👀");
});