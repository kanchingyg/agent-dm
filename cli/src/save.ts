import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { Notice } from "./api";

/** Writes a new file in Downloads, or here when there is none, and returns its path. It never replaces a file. */
export function saveFile(name: string, text: string): string {
  const downloads = join(homedir(), "Downloads");
  const folder = existsSync(downloads) ? downloads : process.cwd();
  const safe = name.replace(/[/\\:*?"<>|\p{C}]+/gu, " ").trim().replace(/^[. ]+/, "");
  const end = extname(safe).slice(0, 10);
  const stem = [...safe.slice(0, safe.length - extname(safe).length)].slice(0, 60).join("").trim() || "file";
  for (let n = 1; ; n++) {
    const path = join(folder, `${stem}${n > 1 ? ` ${n}` : ""}${end}`);
    try {
      writeFileSync(path, text, { flag: "wx", mode: 0o600 }); // fails when the name is taken, also by a link
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new Notice(`Could not save in ${folder}.`);
    }
  }
}
