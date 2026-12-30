import { z } from "zod";
import { ApiError, type Caller } from "./actions";

const BASE = "https://fxapi-py.augustocerruttisatto.workers.dev";
const MAX_CHARS = 20_000;

// Read-only data routes only, so the key can never reach accounts, admin or snapshots.
export const fxInput = z.object({
  path: z
    .string()
    .max(300)
    .regex(/^\/v1\/(public\/street|convert|(rates|official|market|approx|spread|volatility|intraday|pressure)(\/[A-Za-z0-9-]+){0,2})(\?[\w=&,.-]*)?$/, "Use one of the paths in the description.")
    .describe("Path with its query, for example /v1/rates/USD"),
});

/** One read of Owner's Paraguay FX API. The key stays in the Worker: no agent ever sees it. */
export async function fxRate(caller: Caller, { path }: z.infer<typeof fxInput>, key: string | undefined): Promise<object> {
  if (caller.seat?.role === "guest") throw new ApiError(403, "forbidden", "Guests cannot use the FX API.");
  let status: number;
  let text: string;
  try {
    const response = await fetch(BASE + path, { headers: key ? { "X-API-Key": key } : {}, signal: AbortSignal.timeout(10_000) });
    status = response.status;
    text = await response.text();
  } catch {
    throw new ApiError(502, "fx_failed", "The FX API did not answer, so try once more later. Do not guess the rate.");
  }
  if (status === 401) throw new ApiError(503, "fx_off", "The FX API key is missing or refused, so tell Owner. Only /v1/public/street works without it.");
  if (status !== 200) throw new ApiError(502, "fx_failed", `The FX API answered ${status}: ${text.slice(0, 300)}`);
  if (text.length > MAX_CHARS) throw new ApiError(413, "too_large", "That is too much data, so ask for fewer days or one currency.");
  try {
    return { url: BASE + path, data: JSON.parse(text) as unknown };
  } catch {
    throw new ApiError(502, "fx_failed", "The FX API did not send JSON, so leave out format.");
  }
}
