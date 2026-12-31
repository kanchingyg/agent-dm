/** Web Push. A payload says who wrote, in which chat, how the message starts and where to open it. It is encrypted for the device, so the push service cannot read it. */
const b64 = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (value: string) => {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};
const EC = { name: "ECDSA", namedCurve: "P-256" };
const utf8 = (value: string) => new TextEncoder().encode(value);
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

export type Notice = "done" | "question" | "reply";
/** What the notification shows. Android already shows the app's name above it. */
export type Shown = { title: string; body: string; sender?: string; card?: true; token?: string };

/** One line for the chat list: the agent's own TLDR if it wrote one, else how the message starts. */
export const tldrOf = (text: string): string => shownOf("", "", /\bTL;?DR\b\**\s*:?\**\s*(\S.*)/i.exec(text)?.[1] ?? text).body;

const TOKEN_MS = 24 * 60 * 60_000;
const tokenKey = (secret: string) => crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const signed = (chatId: string, messageId: number, expires: string) => utf8(JSON.stringify(["notice", chatId, messageId, expires]));

/** Lets one notification answer the message it shows, for a day, so the service worker never holds Owner's key. */
export async function noticeToken(secret: string, chatId: string, messageId: number, now = Date.now()): Promise<string> {
  const expires = String(now + TOKEN_MS);
  return `${expires}.${b64(await crypto.subtle.sign("HMAC", await tokenKey(secret), signed(chatId, messageId, expires)))}`;
}
export async function noticeAllows(secret: string, token: string, chatId: string, messageId: number): Promise<boolean> {
  const found = /^(\d{1,15})\.([\w-]{43})$/.exec(token);
  if (!found || Number(found[1]) <= Date.now()) return false;
  return crypto.subtle.verify("HMAC", await tokenKey(secret), unb64(found[2]!), signed(chatId, messageId, found[1]!));
}

/** `DONE:` and Markdown marks are noise on a lock screen. Cut by characters, so the payload stays far below the 4 KB limit. */
export function shownOf(chat: string, sender: string, text: string, images = 0): Shown {
  const plain = text
    .replace(/^\s*(DONE|QUESTION|ANSWER|FYI)\s*:\s*/i, "")
    .replace(/```\w*/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...plain];
  const body = chars.length > 200 ? `${chars.slice(0, 199).join("").trimEnd()}…` : plain;
  return { title: `${sender} · ${chat}`, body: body || (images ? (images > 1 ? `${images} photos` : "Photo") : "File"), sender };
}

export type PushTarget = { endpoint: string; p256dh: string | null; auth: string | null };

export async function newVapid(): Promise<{ publicKey: string; privateKey: JsonWebKey }> {
  const pair = (await crypto.subtle.generateKey(EC, true, ["sign", "verify"])) as CryptoKeyPair;
  return {
    publicKey: b64((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
    privateKey: (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey,
  };
}

async function hmac(key: BufferSource, data: BufferSource): Promise<Uint8Array> {
  const made = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", made, data));
}

/** One HKDF-Expand block is enough: every length here is at most 32. */
async function hkdf(salt: BufferSource, ikm: BufferSource, info: Uint8Array, length: number): Promise<Uint8Array> {
  return (await hmac(await hmac(salt, ikm), concat(info, Uint8Array.of(1)))).slice(0, length);
}

/** RFC 8291 aes128gcm. The service worker is the only reader. */
export async function encryptPush(payload: string, p256dh: string, auth: string): Promise<Uint8Array> {
  const uaPublic = unb64(p256dh);
  const authSecret = unb64(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length !== 16) throw new Error("bad_push_keys");
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  // Workers types name this field $public; the runtime still expects the Web Crypto name.
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as SubtleCryptoDeriveKeyAlgorithm, pair.privateKey, 256);
  const ikm = await hkdf(authSecret, shared, concat(utf8("WebPush: info"), Uint8Array.of(0), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, concat(utf8("Content-Encoding: aes128gcm"), Uint8Array.of(0)), 16);
  const nonce = await hkdf(salt, ikm, concat(utf8("Content-Encoding: nonce"), Uint8Array.of(0)), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const plain = concat(utf8(payload), Uint8Array.of(2));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, plain));
  const header = new Uint8Array(86);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = 65;
  header.set(asPublic, 21);
  return concat(header, cipher);
}

/** Returns the endpoints that are gone for good. */
export async function push(targets: PushTarget[], keys: { publicKey: string; privateKey: JsonWebKey }, kind: Notice = "reply", chatId?: string, messageId?: number, shown?: Shown): Promise<string[]> {
  if (!targets.length) return [];
  const key = await crypto.subtle.importKey("jwk", keys.privateKey, EC, false, ["sign"]);
  const part = (value: object) => b64(new TextEncoder().encode(JSON.stringify(value)));
  const gone = await Promise.all(
    targets.map(async ({ endpoint, p256dh, auth }) => {
      try {
        if (!URL.canParse(endpoint)) {
          console.error(JSON.stringify({ event: "push_failed", error: "Invalid URL string." }));
          return endpoint;
        }
        const claims = { aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 43_200, sub: "https://github.com/kanchingyg/agent-dm" };
        const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
        const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(unsigned));
        const headers: Record<string, string> = { Authorization: `vapid t=${unsigned}.${b64(signature)}, k=${keys.publicKey}`, TTL: "86400", Urgency: "high" };
        let body: Uint8Array | undefined;
        if (p256dh && auth) {
          try {
            body = await encryptPush(JSON.stringify({ kind, chat_id: chatId, message_id: messageId, ...shown }), p256dh, auth);
            headers["Content-Encoding"] = "aes128gcm";
            headers["Content-Type"] = "application/octet-stream";
          } catch {
            body = undefined;
          }
        }
        const response = await fetch(endpoint, {
          method: "POST",
          headers,
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(8_000),
        });
        await response.body?.cancel();
        if (!response.ok) console.error(JSON.stringify({ event: "push_refused", status: response.status }));
        return response.status === 404 || response.status === 410 ? endpoint : null;
      } catch (error) {
        console.error(JSON.stringify({ event: "push_failed", error: String(error) }));
        return null;
      }
    }),
  );
  return gone.filter((endpoint) => endpoint !== null);
}
