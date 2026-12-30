import { readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { home, writePrivate } from "./store";

// On a Mac the key lives in the login Keychain. Elsewhere, and in tests, in a file only this user can read:
// on Windows because the user's folder is closed to others, as Windows has no such file modes.
const useKeychain = () => process.platform === "darwin" && !process.env.AGENTDM_HOME;
const file = () => join(home(), "key");
const ITEM = ["-s", "agentdm", "-a", "owner"];

/** AGENTDM_KEY wins, so a script can log in without saving anything. */
export function loadKey(): string | null {
  if (process.env.AGENTDM_KEY) return process.env.AGENTDM_KEY.trim();
  if (useKeychain()) {
    const { success, stdout } = Bun.spawnSync(["/usr/bin/security", "find-generic-password", ...ITEM, "-w"], { stderr: "ignore" });
    return (success && stdout.toString().trim()) || null;
  }
  try {
    if (process.platform !== "win32" && statSync(file()).mode & 0o077) return null; // someone else could have read it, so ask again
    return readFileSync(file(), "utf8").trim() || null;
  } catch {
    return null;
  }
}

export function saveKey(key: string): void {
  if (!useKeychain()) return writePrivate(file(), key);
  // Through stdin and in hex, so the key never shows in the process list and needs no quoting.
  const command = `add-generic-password -U ${ITEM.join(" ")} -X ${Buffer.from(key).toString("hex")}\n`;
  Bun.spawnSync(["/usr/bin/security", "-i"], { stdin: Buffer.from(command), stdout: "ignore", stderr: "ignore" });
  if (loadKey() !== key) throw new Error("The Keychain did not save the key. Unlock it in Keychain Access and log in again.");
}

export function forgetKey(): void {
  if (useKeychain()) Bun.spawnSync(["/usr/bin/security", "delete-generic-password", ...ITEM], { stdout: "ignore", stderr: "ignore" });
  else rmSync(file(), { force: true });
}
