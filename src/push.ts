/** Web Push with no payload: the service worker shows a fixed notification, so no message text leaves. */
const b64 = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const EC = { name: "ECDSA", namedCurve: "P-256" };

export async function newVapid(): Promise<{ publicKey: string; privateKey: JsonWebKey }> {
  const pair = (await crypto.subtle.generateKey(EC, true, ["sign", "verify"])) as CryptoKeyPair;
  return {
    publicKey: b64((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
    privateKey: (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey,
  };
}

/** Returns the endpoints that are gone for good. */
export async function push(endpoints: string[], keys: { publicKey: string; privateKey: JsonWebKey }): Promise<string[]> {
  if (!endpoints.length) return [];
  const key = await crypto.subtle.importKey("jwk", keys.privateKey, EC, false, ["sign"]);
  const part = (value: object) => b64(new TextEncoder().encode(JSON.stringify(value)));
  const gone = await Promise.all(
    endpoints.map(async (endpoint) => {
      try {
        const claims = { aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 43_200, sub: "https://github.com/kanchingyg/agent-dm" };
        const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
        const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(unsigned));
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { Authorization: `vapid t=${unsigned}.${b64(signature)}, k=${keys.publicKey}`, TTL: "86400", Urgency: "high" },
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
