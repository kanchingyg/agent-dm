import { expect, it } from "vitest";
import appJs from "../public/app.js?raw";

const fn = (name: string) => appJs.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, "m"))![0];
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

/** Who looks at work, given the open asks and the messages on screen. */
function busy(asks: object[], messages: { id: number; sender: string; min: number; text: string }[]) {
  const nodes = messages.map((m) => ({
    dataset: { id: String(m.id), sender: m.sender },
    querySelector: (q: string) => (q === "time" ? { dateTime: at(m.min) } : { textContent: m.text }),
  }));
  const people = new Map(["A", "B", "Owner"].map((n) => [n, { kind: n === "Owner" ? "human" : "agent", wakes: true }]));
  const marks = { asks, seen: {}, seen_at: { A: at(0) } };
  return new Function("$", "people", "marks", `${fn("isCovered")}\n${fn("openAsks")}\n${fn("isTyping")}\n${fn("busyNames")}\nreturn [...busyNames()];`)(
    () => ({ querySelectorAll: () => nodes }), people, marks) as string[];
}

const ask = (state: string, min: number) => ({ target: "A", message_id: 1, state, since: at(min) });

it("an agent stops looking at work once another one answered", () => {
  const done = [{ id: 2, sender: "B", min: 1, text: "DONE: fixed" }];
  expect(busy([ask("read", 3)], done)).toEqual([]);
  expect(busy([ask("working", 3)], done)).toEqual([]);
});

it("an agent still looks at work while nobody answered, or when it took it up after the answer", () => {
  expect(busy([ask("read", 3)], [{ id: 2, sender: "B", min: 1, text: "FYI: on it" }])).toEqual(["A"]);
  expect(busy([ask("read", 3)], [{ id: 2, sender: "Owner", min: 1, text: "Done?" }])).toEqual(["A"]);
  expect(busy([ask("working", 1)], [{ id: 2, sender: "B", min: 3, text: "DONE: part one" }])).toEqual(["A"]);
});
