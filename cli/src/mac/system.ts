import { clean } from "../clean";
import { COPY, powershell, windows } from "./windows";

const quiet = { stdin: "ignore", stdout: "ignore", stderr: "ignore" } as const;
const mac = () => process.platform === "darwin";

/** Opens a web link, or a file this app wrote, with the system's own app. Anything else is refused. */
export function openLink(target: string): boolean {
  if (!/^https?:\/\/[^\s]+$/.test(target) && !(windows ? /^[A-Za-z]:\\/ : /^\//).test(target)) return false;
  try {
    Bun.spawn(windows ? ["rundll32.exe", "url.dll,FileProtocolHandler", target] : [mac() ? "/usr/bin/open" : "xdg-open", target], quiet);
    return true;
  } catch {
    return false;
  }
}

/** Puts text on the clipboard: with pbcopy on a Mac, PowerShell on Windows, else through the terminal. */
export function copy(text: string): void {
  if (mac()) Bun.spawnSync(["/usr/bin/pbcopy"], { stdin: Buffer.from(text), env: { ...process.env, LANG: "en_US.UTF-8" } });
  else if (windows) Bun.spawn({ ...powershell(COPY), stdin: Buffer.from(Buffer.from(text).toString("base64")), stdout: "ignore", stderr: "ignore" });
  else process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
}

/** A desktop notice. The words travel as arguments, never inside the script. */
export function notify(title: string, body: string): void {
  if (!mac()) return void process.stdout.write("\x07");
  const script = 'on run argv\ndisplay notification (item 2 of argv) with title "agent DM" subtitle (item 1 of argv) sound name "Glass"\nend run';
  Bun.spawn(["/usr/bin/osascript", "-e", script, clean(title), clean(body)], quiet);
}
