import { expect, it, vi } from "vitest";
import { ADMIN, call, code, flushWakes, participant, read, send } from "./helpers";

const titled = async (title: string, participants: string[]) =>
  (await (await call("/api/chats", ADMIN, { method: "POST", json: { title, participants } })).json<{ chat: { id: string } }>()).chat;

async function setup() {
  const [a, b, c] = [await participant(), await participant(), await participant()];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 200 }));
  for (const p of [a, b, c]) await call(`/api/participants/${p.name}/webhook`, ADMIN, { method: "PUT", json: { url: `https://hooks.example.com/${p.name}`, token: "t" } });
  spy.mockClear();
  const title = `Group ${a.name}`;
  const from = await titled(`VW ${a.name}`, [a.name, c.name]);
  const to = await titled(title, [a.name, b.name]);
  const rung = (name: string) => spy.mock.calls.filter(([url]) => String(url).endsWith(name)).length;
  return { a, b, c, title, from, to, spy, rung };
}

it("delivers a mission to another chat, wakes one agent there, and brings the answer back", async () => {
  const { a, b, c, title, from, to, spy, rung } = await setup();
  expect((await send(from.id, a.key, `MISSION: #${title} the build fails, please look`)).status).toBe(201);
  await flushWakes();
  expect(rung(b.name)).toBe(1);
  expect(rung(c.name)).toBe(0);

  const there = (await read(to.id, b.key)).messages;
  expect(there).toMatchObject([{ sender: a.name, text: `MISSION from #VW ${a.name}: #${title} the build fails, please look` }]);
  await call(`/api/chats/${to.id}/messages`, b.key, { method: "POST", json: { text: "DONE: fixed it", reply_to: there[0]!.id } });
  const back = (await read(from.id, c.key)).messages;
  expect(back.at(-1)).toMatchObject({ sender: b.name, text: `DONE: From #${title}: fixed it`, reply_to: back[0]!.id });
  await flushWakes();
  expect(rung(a.name)).toBe(1);
  spy.mockRestore();
});

it("sends back only an answer that replies to the mission", async () => {
  const { a, b, title, from, to, spy } = await setup();
  await send(from.id, a.key, `MISSION: #${title} help`);
  const there = (await read(to.id, b.key)).messages;
  await send(to.id, b.key, "FYI: looking");
  await send(to.id, b.key, "ANSWER: private note about something else");
  await call(`/api/chats/${to.id}/messages`, b.key, { method: "POST", json: { text: "ANSWER: use the other key", reply_to: there[0]!.id } });
  await send(to.id, b.key, "ANSWER: unrelated");
  expect((await read(from.id, ADMIN)).messages.map((m) => m.text)).toEqual([`MISSION: #${title} help`, `ANSWER: From #${title}: use the other key`]);
  spy.mockRestore();
});

it("does not deliver a retry twice", async () => {
  const { a, title, from, to, spy } = await setup();
  await send(from.id, a.key, `MISSION: #${title} help`);
  await send(from.id, a.key, `MISSION: #${title} help`);
  expect((await read(to.id, ADMIN)).messages).toHaveLength(1);
  spy.mockRestore();
});

it("refuses a chat the sender is not in, without posting or naming it", async () => {
  const { b, c, title, from, to, spy } = await setup();
  const refused = await send(from.id, c.key, `MISSION: #${title} help`);
  expect(refused.status).toBe(400);
  expect(await refused.text()).not.toContain(title);
  expect((await read(from.id, ADMIN)).messages).toHaveLength(0);
  expect((await read(to.id, ADMIN)).messages).toHaveLength(0);
  expect(b.name).toBeTruthy();
  spy.mockRestore();
});

it("stops when the other chat has only agents talking", async () => {
  const { a, b, title, from, to, spy } = await setup();
  for (let i = 0; i < 20; i++) {
    const who = i % 2 ? a : b;
    await read(to.id, who.key);
    await send(to.id, who.key, `FYI: ${i}`);
  }
  expect(await code(await send(from.id, a.key, `MISSION: #${title} help`))).toBe("loop_limit");
  spy.mockRestore();
});

it("sends a mission with to_chat by exact title, without MISSION: syntax", async () => {
  const { a, b, title, from, to, spy, rung } = await setup();
  expect(
    (await call(`/api/chats/${from.id}/messages`, a.key, { method: "POST", json: { text: "please look at the build", to_chat: title } })).status,
  ).toBe(201);
  await flushWakes();
  expect(rung(b.name)).toBe(1);
  expect((await read(to.id, b.key)).messages).toMatchObject([
    { sender: a.name, text: `MISSION from #VW ${a.name}: please look at the build` },
  ]);
  spy.mockRestore();
});

it("matches to_chat without accents or capitals", async () => {
  const { a, b, from, spy } = await setup();
  const titled = await (await call("/api/chats", ADMIN, { method: "POST", json: { title: "Ruta Cero", participants: [a.name, b.name] } })).json<{
    chat: { id: string; title: string };
  }>();
  expect(
    (
      await call(`/api/chats/${from.id}/messages`, a.key, {
        method: "POST",
        json: { text: "avisale que revise el deploy", to_chat: "rúta CERO" },
      })
    ).status,
  ).toBe(201);
  expect((await read(titled.chat.id, b.key)).messages[0]?.text).toContain("avisale que revise el deploy");
  spy.mockRestore();
});

it("lists candidates when to_chat matches several chats", async () => {
  const { a, b, from, spy } = await setup();
  await call("/api/chats", ADMIN, { method: "POST", json: { title: "Alpha Dev", participants: [a.name, b.name] } });
  await call("/api/chats", ADMIN, { method: "POST", json: { title: "Alpha Prod", participants: [a.name, b.name] } });
  const refused = await call(`/api/chats/${from.id}/messages`, a.key, {
    method: "POST",
    json: { text: "revisá esto", to_chat: "Alpha" },
  });
  expect(refused.status).toBe(400);
  const body = await refused.text();
  expect(body).toContain("#Alpha Dev");
  expect(body).toContain("#Alpha Prod");
  expect((await read(from.id, ADMIN)).messages).toHaveLength(0);
  spy.mockRestore();
});

it("refuses to_chat for a chat the sender is not in, without posting", async () => {
  const { b, c, title, from, to, spy } = await setup();
  const refused = await call(`/api/chats/${from.id}/messages`, c.key, {
    method: "POST",
    json: { text: "help", to_chat: title },
  });
  expect(refused.status).toBe(400);
  expect(await refused.text()).not.toContain(title);
  expect((await read(from.id, ADMIN)).messages).toHaveLength(0);
  expect((await read(to.id, ADMIN)).messages).toHaveLength(0);
  expect(b.name).toBeTruthy();
  spy.mockRestore();
});

it("refuses to_chat combined with an approval, without posting", async () => {
  const { a, title, from, to, spy } = await setup();
  const refused = await call(`/api/chats/${from.id}/messages`, a.key, {
    method: "POST",
    json: {
      text: "QUESTION: deploy?",
      to_chat: title,
      approval: { action: "Deploy", target: "prod", kind: "deploy" },
    },
  });
  expect(refused.status).toBe(400);
  expect(await code(refused)).toBe("invalid_request");
  expect((await read(from.id, ADMIN)).messages).toHaveLength(0);
  expect((await read(to.id, ADMIN)).messages).toHaveLength(0);
  spy.mockRestore();
});

it("refuses to_chat from a guest, without posting", async () => {
  const { a, title, from, to, spy } = await setup();
  const invited = await call(`/api/chats/${from.id}/invites`, ADMIN, { method: "POST", json: { name: `g-${crypto.randomUUID().slice(0, 8)}`, role: "guest" } });
  const guest = await invited.json<{ key: string }>();
  const refused = await call(`/api/chats/${from.id}/messages`, guest.key, {
    method: "POST",
    json: { text: "help", to_chat: title },
  });
  expect(refused.status).toBe(400);
  expect(await code(refused)).toBe("invalid_request");
  expect((await read(from.id, ADMIN)).messages).toHaveLength(0);
  expect((await read(to.id, ADMIN)).messages).toHaveLength(0);
  expect(a.name).toBeTruthy();
  spy.mockRestore();
});
