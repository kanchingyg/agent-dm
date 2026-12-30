import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { powershell, windows } from "./mac/windows";
import { home, writePrivate } from "./store";

const INSTALL = "https://raw.githubusercontent.com/kanchingyg/agent-dm/main/cli/install";
const NEWEST = "https://api.github.com/repos/kanchingyg/agent-dm/commits?sha=main&path=cli&per_page=1";
const mark = () => join(home(), "installed");

/** The newest commit that touched the terminal app, or null when GitHub does not say. */
export async function newest(fetcher: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await fetcher(NEWEST, { signal: AbortSignal.timeout(8_000) });
    const sha = response.ok ? ((await response.json()) as { sha?: unknown }[])[0]?.sha : null;
    return typeof sha === "string" ? sha : null;
  } catch {
    return null; // offline: the next start asks again
  }
}

/** Runs the installer, which swaps the program in one step and leaves the open one working. */
export async function install(output: "inherit" | "ignore", sha?: string | null): Promise<boolean> {
  sha ??= await newest();
  const command = windows
    ? powershell(`[Net.ServicePointManager]::SecurityProtocol = "Tls12"; Invoke-RestMethod -UseBasicParsing ${INSTALL}.ps1 | Invoke-Expression`)
    : { cmd: ["/bin/bash", "-c", `set -o pipefail; curl -fsSL ${INSTALL}.sh | bash`] };
  if (await Bun.spawn({ ...command, stdio: ["ignore", output, output] }).exited) return false;
  if (sha) writePrivate(mark(), sha);
  return true;
}

/** On opening: gets the newest version in the background. True when one was installed. Only for the installed program, not a checkout. */
export async function autoUpdate(): Promise<boolean> {
  const program = windows ? join(homedir(), ".agentdm", "bin", "agentdm.exe") : join(homedir(), ".local", "bin", "agentdm");
  if (process.execPath.toLowerCase() !== program.toLowerCase()) return false;
  const sha = await newest();
  let have = "";
  try {
    have = readFileSync(mark(), "utf8").trim();
  } catch {
    // never updated by itself yet
  }
  return !!sha && sha !== have && (await install("ignore", sha));
}
