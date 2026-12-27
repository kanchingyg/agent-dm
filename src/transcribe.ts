import { ApiError } from "./actions";

const MAX_AUDIO_BYTES = 10_000_000; // a few minutes of compressed speech
const EXTENSIONS: Record<string, string> = { "audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/wav": "wav", "audio/mpeg": "mp3" };

const GROQ = { name: "Groq", url: "https://api.groq.com/openai/v1/audio/transcriptions", model: "whisper-large-v3-turbo" };
const MISTRAL = { name: "Mistral", url: "https://api.mistral.ai/v1/audio/transcriptions", model: "voxtral-mini-latest" };

/** Speech to text: the key says whose. The audio is passed on and never stored; the language is detected. */
export async function transcribe(request: Request, apiKey: string | undefined): Promise<{ text: string }> {
  if (!apiKey) throw new ApiError(503, "voice_off", "Voice is off, so paste a Mistral or Groq key.");
  const provider = apiKey.startsWith("gsk_") ? GROQ : MISTRAL;
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0]!;
  const extension = EXTENSIONS[type];
  if (!extension) throw new ApiError(400, "invalid_request", "Send a webm, mp4, ogg, wav or mp3 recording.");
  const tooBig = () => new ApiError(413, "too_large", "The recording is too long, so record a shorter one.");
  if (Number(request.headers.get("Content-Length")) > MAX_AUDIO_BYTES) throw tooBig();
  const audio = await request.blob();
  if (audio.size > MAX_AUDIO_BYTES) throw tooBig();

  const form = new FormData();
  form.set("file", audio, `speech.${extension}`);
  form.set("model", provider.model);
  const response = await fetch(provider.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    console.error(JSON.stringify({ event: "transcribe_failed", status: response.status }));
    if (response.status === 401) throw new ApiError(503, "voice_off", `${provider.name} refused that key, so paste a new one.`);
    throw new ApiError(502, "transcribe_failed", "Transcription failed, so try again or type the message.");
  }
  const { text } = await response.json<{ text: string }>();
  return { text: text.trim() };
}
