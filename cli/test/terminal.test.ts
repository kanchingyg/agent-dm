import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { CI: _, CONTINUOUS_INTEGRATION: __, ...inherited } = process.env; // Ink draws nothing under CI

/** The real app in a real terminal, against a server with nothing in it. */
async function leave(how: (app: { write: (keys: string) => void; kill: (signal: NodeJS.Signals) => void }) => void | Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), "agentdm-"));
  const server = Bun.serve({ port: 0, fetch: (request) => Response.json(new URL(request.url).pathname === "/api/chats" ? { chats: [] } : { participants: [] }) });
  let out = "";
  const app = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.tsx")], {
    env: { ...inherited, AGENTDM_HOME: home, AGENTDM_URL: `http://localhost:${server.port}`, AGENTDM_KEY: "test-key", TERM: "xterm-256color" },
    terminal: { cols: 100, rows: 30, data: (_, data) => void (out += new TextDecoder().decode(data)) },
  });
  try {
    for (let i = 0; i < 200 && !out.includes("Online"); i++) await Bun.sleep(25);
    app.terminal!.write("draft");
    await Bun.sleep(150);
    await how({ write: (keys) => void app.terminal!.write(keys), kill: (signal) => app.kill(signal) });
    await Promise.race([app.exited, Bun.sleep(3000)]);
    expect(app.exitCode ?? app.signalCode).not.toBeNull();
    await Bun.sleep(50);
    const end = (mode: number) => out.lastIndexOf(`\x1b[?${mode}l`) > out.lastIndexOf(`\x1b[?${mode}h`);
    expect([1000, 1002, 1003, 1004, 1006, 1049].filter((mode) => !end(mode))).toEqual([]);
    expect(readFileSync(join(home, "state.json"), "utf8")).toContain("draft");
  } finally {
    app.kill("SIGKILL");
    void server.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
}

test("Ctrl+C in a menu gives the terminal back", () => leave(async ({ write }) => {
  write("\x0f");
  await Bun.sleep(400);
  write("\x03");
}), 15_000);
for (const signal of ["SIGINT", "SIGTERM"] as const) test(`${signal} gives the terminal back and keeps the draft`, () => leave(({ kill }) => kill(signal)), 15_000);
