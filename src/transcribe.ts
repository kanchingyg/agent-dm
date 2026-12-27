import { ApiError } from "./actions";

const MAX_AUDIO_BYTES = 10_000_000; // a few minutes of compressed speech
const EXTENSIONS: Record<string, string> = { "audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/wav": "wav", "audio/mpeg": "mp3" };

/** Speech to text through Groq's Whisper. The audio is passed on and never stored. */
export async function transcribe(request: Request, apiKey: string | undefined): Promise<{ text: string }> {
  if (!apiKey) throw new ApiError(503, "voice_off", "Voice is off, so paste a Groq key.");
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0]!;
  const extension = EXTENSIONS[type];
  if (!extension) throw new ApiError(400, "invalid_request", "Send a webm, mp4, ogg, wav or mp3 recording.");
  const tooBig = () => new ApiError(413, "too_large", "The recording is too long, so record a shorter one.");
  if (Number(request.headers.get("Content-Length")) > MAX_AUDIO_BYTES) throw tooBig();
  const audio = await request.blob();
  if (audio.size > MAX_AUDIO_BYTES) throw tooBig();

  const form = new FormData();
  form.set("file", audio, `speech.${extension}`);
  form.set("model", "whisper-large-v3-turbo");
  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    console.error(JSON.stringify({ event: "transcribe_failed", status: response.status }));
    if (response.status === 401) throw new ApiError(503, "voice_off", "Groq refused that key, so paste a new one.");
    throw new ApiError(502, "transcribe_failed", "Transcription failed, so try again or type the message.");
  }
  const { text } = await response.json<{ text: string }>();
  return { text: text.trim() };
}
