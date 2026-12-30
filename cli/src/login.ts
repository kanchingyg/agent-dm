import { Api, ApiError, Notice } from "./api";
import { forgetKey, loadKey, saveKey } from "./keychain";
import { forgetPrefs, loadPrefs, type Prefs, savePrefs } from "./store";

/** Wrong use of a command: the exit code is 2. */
export class Usage extends Notice {}

/** A server address as its origin. The key travels there, so only https, except on this computer. */
export function serverUrl(text: string): string {
  let url: URL | null = null;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    // answered below
  }
  const local = !!url && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
  // What was typed is never repeated: it could be a key in the wrong place.
  if (!url || !(local || url.hostname.includes("."))) throw new Usage("That is not a server address. It looks like https://dm.example.com. Never type a key in a command: it would stay in the shell history. Run: agentdm login");
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new Usage("The address must start with https://, so nobody can read the key on its way.");
  return url.origin;
}

/** AGENTDM_URL wins over the saved address. */
export const currentUrl = (prefs: Prefs): string | undefined => {
  const url = process.env.AGENTDM_URL || prefs.url;
  return url && serverUrl(url);
};

/** Saves the address. A key and drafts for another server are dropped, so they never go to this one. */
export function saveUrl(text: string): string {
  const url = serverUrl(text);
  const old = loadPrefs().url;
  if (old && old !== url) {
    forgetKey();
    forgetPrefs();
  }
  savePrefs({ ...loadPrefs(), url });
  return url;
}

/** One line from the keyboard. A hidden one shows nothing at all. */
function ask(label: string, hidden = false): Promise<string> {
  const { stdin, stderr } = process;
  stderr.write(label);
  return new Promise((resolve, reject) => {
    let text = "";
    const finish = (problem?: Error) => {
      stdin.off("data", read);
      stdin.setRawMode(false);
      stdin.pause();
      stderr.write("\n");
      if (problem) reject(problem);
      else resolve(text.trim());
    };
    const read = (chunk: Buffer | string) => {
      for (const letter of chunk.toString().replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")) {
        if (letter === "\r" || letter === "\n") return finish();
        if (letter === "\x03" || letter === "\x04") return finish(new Notice("Cancelled."));
        if (letter === "\x7f" || letter === "\b") {
          if (text && !hidden) stderr.write("\b \b");
          text = text.slice(0, -1);
        } else if (letter >= " ") {
          text += letter;
          if (!hidden) stderr.write(letter);
        }
      }
    };
    stdin.setRawMode(true);
    stdin.on("data", read);
    stdin.resume();
  });
}

/** Asks for what is missing, checks the key with the server and saves both. */
export async function login(address?: string): Promise<{ url: string; key: string }> {
  if (process.env.AGENTDM_KEY) throw new Notice("AGENTDM_KEY is set, so agentdm already uses that key. To save another one, run: unset AGENTDM_KEY");
  const typed = process.stdin.isTTY;
  let url = address ? serverUrl(address) : currentUrl(loadPrefs());
  if (!url) {
    if (!typed) throw new Usage("Say which server: agentdm login https://dm.example.com");
    url = serverUrl(await ask("Server address: "));
  }
  const key = typed ? await ask(`Admin key for ${url} (nothing shows as you paste it): `, true) : (await Bun.stdin.text()).trim();
  if (!key) throw new Notice("No key given.");
  // Anything else cannot go in a header, and would look like a broken connection.
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Notice("That is not a key. Copy only the key and try again.");
  try {
    await new Api(url, key).people();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new Notice("Wrong key.");
    if (error instanceof ApiError && error.status === 403) throw new Notice("That is a participant key. Use the admin key.");
    throw error;
  }
  saveUrl(url);
  saveKey(key);
  return { url, key };
}

export function logout(): void {
  forgetKey();
  forgetPrefs();
}

/** The API with the saved login, or a line that says how to log in. */
export function connect(prefs: Prefs): Api {
  const url = currentUrl(prefs);
  const key = loadKey();
  if (!url || !key) throw new Notice("Not logged in. Run: agentdm login");
  return new Api(url, key);
}
