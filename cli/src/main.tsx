#!/usr/bin/env bun
import { parseArgs, type ParseArgsConfig } from "node:util";
import pkg from "../package.json";
import { Api, describe, Notice } from "./api";
import { loadKey } from "./keychain";
import { connect, currentUrl, login, logout, saveUrl, Usage } from "./login";
import { powershell } from "./mac/windows";
import { loadPrefs, MOST_PANES } from "./store";

const INSTALL = "https://raw.githubusercontent.com/kanchingyg/agent-dm/main/cli/install";
const HELP = `agentdm ${pkg.version}: agent DM in the terminal

  agentdm                     open the app
  agentdm open <chat>...      open the app on a chat, or on up to 9 side by side
  agentdm login [address]     log in (asks for the key)
  agentdm logout              forget the key and drafts on this computer
  agentdm chats [--all] [--json]
  agentdm read [chat] [-n 20] [--json]
  agentdm send [-c chat] [--reply id] [--file report.md]... [--image photo.png]... "text"
                              without text, or with -, reads it from a pipe
  agentdm search words
  agentdm export [chat]       the whole chat as Markdown
  agentdm doctor              check that everything works
  agentdm update              install the newest version
  agentdm help, agentdm --version

A chat is its id or part of its title. Without one: the chat last open in the app, or the newest.
Approving and reacting have no command, on purpose: do it in the app.
AGENTDM_URL and AGENTDM_KEY win over the saved login.
Exit codes: 0 done, 1 failed, 2 wrong usage.`;

// Waits until everything is written, so a long answer into a pipe is never cut.
const print = (text: string) => Bun.write(Bun.stdout, `${text}\n`);

/** What was typed is never repeated in an error: it could be a key. */
function parse<T extends NonNullable<ParseArgsConfig["options"]>>(args: string[], options: T, most: number, usage: string) {
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch {
    // answered below
  }
  if (!parsed || parsed.positionals.length > most) throw new Usage(`Use it like this: agentdm ${usage}`);
  return parsed;
}
function whole(text: string | undefined, most: number, problem: string): number | undefined {
  if (text === undefined) return undefined;
  const number = /^#?(\d+)$/.exec(text)?.[1];
  if (!number || +number < 1 || +number > most) throw new Usage(problem);
  return +number;
}

async function openApp(wanted: string[] = []): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Usage("The app needs a terminal.");
  const { ensureDraftDirs, syncOutbox } = await import("./outbox");
  const { startupUpdate } = await import("./update");
  ensureDraftDirs();
  const url = currentUrl(loadPrefs());
  const key = loadKey();
  const api = url && key ? new Api(url, key) : await login().then((made) => new Api(made.url, made.key));
  const prefs = loadPrefs();
  try {
    await syncOutbox(api, prefs);
  } catch (error) {
    console.error(`agentdm: ${describe(error)}`);
  }
  void startupUpdate();
  const { findChat } = await import("./plain");
  const chats = wanted.length ? await api.chats() : [];
  const start = wanted.map((one) => findChat(chats, one).id);
  const { runApp } = await import("./ui/app");
  const last = await runApp(api, prefs, start);
  if (last) await print(last);
}

async function run([command, ...args]: string[]): Promise<number> {
  if (args.some((arg, i) => (arg === "--help" || arg === "-h") && !args.slice(0, i).includes("--"))) command = "help";
  switch (command) {
    case undefined:
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        await print(HELP);
        return 1;
      }
      await openApp();
      return 0;
    case "help":
    case "--help":
    case "-h":
      await print(HELP);
      return 0;
    case "version":
    case "--version":
    case "-v":
      await print(pkg.version);
      return 0;
    case "open": {
      const { positionals } = parse(args, {}, MOST_PANES, `open <chat>..., up to ${MOST_PANES}`);
      if (!positionals[0]) throw new Usage("Name a chat: agentdm open <chat>");
      await openApp(positionals);
      return 0;
    }
    case "login": {
      const { values, positionals } = parse(args, { "save-url": { type: "string" } }, 1, "login [address]. Never type the key in a command: it would stay in the shell history. It is asked for after");
      if (values["save-url"] !== undefined) await print(`Address saved: ${saveUrl(values["save-url"])}`); // for install.sh
      else {
        const { url } = await login(positionals[0]);
        await print(`Logged in to ${url}. Run: agentdm`);
      }
      return 0;
    }
    case "logout":
      parse(args, {}, 0, "logout");
      logout();
      await print(`Logged out. The key and drafts are gone from this computer.${process.env.AGENTDM_KEY ? " AGENTDM_KEY is still set. To remove it, run: unset AGENTDM_KEY" : ""}`);
      return 0;
    case "chats": {
      const { values } = parse(args, { all: { type: "boolean", short: "a" }, json: { type: "boolean" } }, 0, "chats [--all] [--json]");
      const { chatsText } = await import("./plain");
      await print(await chatsText(connect(loadPrefs()), { all: values.all, asJson: values.json }));
      return 0;
    }
    case "read": {
      const { values, positionals } = parse(args, { number: { type: "string", short: "n" }, json: { type: "boolean" } }, 1, "read [chat] [-n 20] [--json]");
      const count = whole(values.number, 200, "-n goes from 1 to 200. For everything: agentdm export");
      const { readText } = await import("./plain");
      const prefs = loadPrefs();
      await print(await readText(connect(prefs), prefs, { chat: positionals[0], count, asJson: values.json }));
      return 0;
    }
    case "send": {
      const { values, positionals } = parse(args, { chat: { type: "string", short: "c" }, reply: { type: "string" }, file: { type: "string", multiple: true }, image: { type: "string", multiple: true } }, 1,
        'send [-c chat] [--reply id] [--file report.md] [--image photo.png] "text". Put the text in quotes');
      const reply = whole(values.reply, Number.MAX_SAFE_INTEGER, "--reply needs a message number. See them with: agentdm read");
      const prefs = loadPrefs();
      const api = connect(prefs);
      let text = positionals[0];
      const wait = text === undefined && !process.stdin.isTTY && !values.file && !values.image;
      if (text === "-" || wait) text = await Bun.stdin.text();
      const { sendText } = await import("./plain");
      await print(await sendText(api, prefs, { chat: values.chat, text: text ?? "", reply, files: values.file, images: values.image }));
      return 0;
    }
    case "search": {
      const { positionals } = parse(args, {}, 100, "search words");
      const { searchText } = await import("./plain");
      await print(await searchText(connect(loadPrefs()), positionals.join(" ")));
      return 0;
    }
    case "export": {
      const { positionals } = parse(args, {}, 1, "export [chat] > chat.md");
      const { exportText } = await import("./plain");
      const prefs = loadPrefs();
      await print(await exportText(connect(prefs), prefs, positionals[0]));
      return 0;
    }
    case "doctor": {
      parse(args, {}, 0, "doctor");
      const { text, ok } = await (await import("./doctor")).doctor();
      await print(text);
      return ok ? 0 : 1;
    }
    case "update": {
      parse(args, {}, 0, "update");
      const command = process.platform === "win32"
        ? powershell(`[Net.ServicePointManager]::SecurityProtocol = "Tls12"; Invoke-RestMethod -UseBasicParsing ${INSTALL}.ps1 | Invoke-Expression`)
        : { cmd: ["/bin/bash", "-c", `set -o pipefail; curl -fsSL ${INSTALL}.sh | bash`] };
      const done = await Bun.spawn({ ...command, stdio: ["ignore", "inherit", "inherit"] }).exited;
      if (done) throw new Notice("The update did not finish. The version you had still works.");
      return 0;
    }
    default:
      throw new Usage("There is no such command. See them all: agentdm help");
  }
}

try {
  process.exit(await run(process.argv.slice(2))); // all is printed by now, and nothing left over may hold the prompt
} catch (error) {
  const closed = (error as { code?: string } | null)?.code === "EPIPE"; // the reader left, as in `agentdm read | head`
  if (!closed) console.error(describe(error).replace(/\s*\n\s*/g, " "));
  process.exit(closed ? 0 : error instanceof Usage ? 2 : 1);
}
