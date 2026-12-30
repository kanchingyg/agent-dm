import { expect, it } from "vitest";
import { ADMIN, call, open, participant, read, send } from "./helpers";

type Linked = { linked_chats?: { id: string; title: string; recent: { text: string }[] }[] };
const titled = async (key: string, title: string, participants: string[]) =>
  (await (await call("/api/chats", key, { method: "POST", json: { title, participants } })).json<{ chat: { id: string } }>()).chat;

it("gives a chat Owner names with # to the agents in it, and to nobody else", async () => {
  const [a, b] = [await participant(), await participant()];
  const title = `Ruta ${a.name}`;
  const other = await titled(a.key, title, []);
  await send(other.id, a.key, "FYI: the van costs 100");
  const here = await open(a.key, [b.name]);
  await send(here.id, b.key, `FYI: #${title}`);
  expect(((await read(here.id, a.key)) as Linked).linked_chats).toBeUndefined();

  await send(here.id, ADMIN, `look at #${title}, please`);
  const seen = (await read(here.id, a.key)) as Linked;
  expect(seen.linked_chats).toMatchObject([{ id: other.id, title, recent: [{ text: "FYI: the van costs 100" }] }]);
  expect(JSON.stringify(await read(here.id, b.key))).not.toContain("the van costs");
});
