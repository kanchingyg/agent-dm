import chalk from "chalk";
import { existsSync } from "node:fs";
import { join } from "node:path";
import pkg from "../package.json";
import { Api, ApiError, describe } from "./api";
import { loadKey } from "./keychain";
import { currentUrl } from "./login";
import { home, loadPrefs } from "./store";

/** One line per check. A failing one says what to do. */
export async function doctor(): Promise<{ text: string; ok: boolean }> {
  const lines: string[] = [];
  let ok = true;
  const line = (good: boolean, name: string, value: string) => {
    ok &&= good;
    const mark = good ? "ok  " : "FAIL";
    lines.push(`${process.stdout.isTTY ? (good ? chalk.green : chalk.red)(mark) : mark}  ${name.padEnd(9)} ${value}`);
  };

  line(true, "Version", `${pkg.version} on ${process.platform} ${process.arch}`);
  const { columns, rows, isTTY } = process.stdout;
  if (!isTTY) line(true, "Terminal", "not a terminal, so no size or colors");
  else {
    const small = columns < 50 || rows < 20;
    line(!small, "Terminal", `${columns}×${rows}, ${{ 0: "no", 1: "16", 2: "256", 3: "16 million" }[chalk.level]} colors${small ? ". Make the window at least 50×20." : ""}`);
  }

  let url: string | undefined;
  try {
    url = currentUrl(loadPrefs());
    line(!!url, "Address", url ? `${url}${process.env.AGENTDM_URL ? " (from AGENTDM_URL)" : ""}` : "none. Run: agentdm login");
  } catch (error) {
    line(false, "Address", describe(error));
  }
  const key = loadKey();
  const place = process.env.AGENTDM_KEY ? "AGENTDM_KEY" : process.platform === "darwin" && !process.env.AGENTDM_HOME ? "the login Keychain, as agentdm" : join(home(), "key");
  line(!!key, "Key", key ? `kept in ${place}` : "none. Run: agentdm login");

  if (url && key) {
    const api = new Api(url, key);
    const from = performance.now();
    try {
      await api.people();
      line(true, "Server", `answered in ${Math.round(performance.now() - from)} ms, key accepted`);
      const voice = await api.voice().catch(() => null);
      line(voice !== null, "Voice", voice === null ? "did not answer. Try again." : voice ? "on" : "off. Turn it on in the app with the voice key.");
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0;
      line(false, "Server", status === 401 ? "wrong key. Run: agentdm login" : status === 403 ? "that is a participant key. Run: agentdm login, with the admin key" : status ? describe(error) : "not reached. Check the internet connection and the address.");
    }
  }
  if (process.platform === "darwin") {
    for (const [path, use] of [["/usr/bin/pbcopy", "copying"], ["/usr/bin/osascript", "notices"], ["/usr/bin/sips", "images"]] as const) {
      const there = existsSync(path);
      line(there, path.slice(9), there ? "found" : `missing, so ${use} will not work. It is part of macOS: update macOS to get it back.`);
    }
  }
  if (process.platform === "win32") {
    const there = !!Bun.which("powershell.exe");
    line(there, "Helper", there ? "powershell found" : "powershell.exe is missing, so copying, images and dictation will not work.");
  }
  return { text: lines.join("\n"), ok };
}
