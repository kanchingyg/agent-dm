import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import pkg from "../package.json";

const INSTALL = "https://raw.githubusercontent.com/kanchingyg/agent-dm/main/cli/install";
const STAGED = join(homedir(), ".local/bin", ".agentdm.staged");
const PENDING = join(homedir(), ".config", "agentdm", "update.pending");

async function remoteVersion(): Promise<string | null> {
  try {
    const response = await fetch("https://raw.githubusercontent.com/kanchingyg/agent-dm/main/cli/package.json", { signal: AbortSignal.timeout(8_000) });
    if (!response.ok) return null;
    const data = (await response.json()) as { version?: string };
    return data.version ?? null;
  } catch (error) {
    console.error(`agentdm: update check failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

function newer(remote: string, local: string): boolean {
  const toParts = (v: string) => v.split(".").map((n) => parseInt(n, 10) || 0);
  const [a, b] = [toParts(remote), toParts(local)];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

/** Applies a build that was downloaded during an earlier run. */
export function applyStagedUpdate(): void {
  try {
    if (!existsSync(STAGED)) return;
    const bin = join(homedir(), ".local/bin", "agentdm");
    renameSync(STAGED, bin);
    if (existsSync(PENDING)) Bun.write(PENDING, "");
  } catch (error) {
    console.error(`agentdm: could not apply staged update: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Downloads a newer build without touching the running binary. */
export async function stageUpdate(): Promise<void> {
  const remote = await remoteVersion();
  if (!remote || !newer(remote, pkg.version)) return;
  try {
    const proc = Bun.spawn(["/bin/bash", "-c", `set -o pipefail; curl -fsSL ${INSTALL}.sh | bash -s --`], {
      env: { ...process.env, AGENTDM_STAGE: STAGED },
      stdout: "ignore",
      stderr: "inherit",
    });
    const code = await proc.exited;
    if (code === 0 && existsSync(STAGED)) writeFileSync(PENDING, remote, { mode: 0o600 });
  } catch (error) {
    console.error(`agentdm: update download failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function pendingVersion(): string | null {
  try {
    if (!existsSync(PENDING)) return null;
    const text = readFileSync(PENDING, "utf8").trim();
    return text || null;
  } catch {
    return null;
  }
}

export async function startupUpdate(): Promise<void> {
  applyStagedUpdate();
  await stageUpdate();
}