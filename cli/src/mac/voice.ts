import { randomUUID } from "node:crypto";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApiError, describe, Notice } from "../api";
import { type Edit, insert } from "../edit";
import { askVoiceKey } from "../screens/voice";
import type { Session } from "../session";
import { mac, tempDir } from "./media";
import { powershell, RECORD as WINDOWS_RECORD, windows } from "./windows";

const SECONDS = 120;
const NO_SOUND = mac
  ? "Nothing was recorded. Allow the microphone: System Settings, Privacy & Security, Microphone, turn on Terminal. Then open Terminal again."
  : windows
    ? "Nothing was recorded. Check the microphone, and allow it: Settings, Privacy & security, Microphone, let desktop apps use it."
    : "Nothing was recorded. Check the microphone.";

// Records while the second file exists. A refused microphone gives silence, not an error, so the loudest sound is kept.
// 1633772320 is AAC ("aac " as a number); access 1 and 2 mean restricted and denied.
const RECORD = `ObjC.import("AVFoundation");
function run(argv) {
  const access = $.AVCaptureDevice.authorizationStatusForMediaType("soun");
  if (access === 1 || access === 2) return "refused";
  const settings = $({ AVFormatIDKey: 1633772320, AVSampleRateKey: 44100, AVNumberOfChannelsKey: 1 });
  const recorder = $.AVAudioRecorder.alloc.initWithURLSettingsError($.NSURL.fileURLWithPath(argv[0]), settings, null);
  recorder.setMeteringEnabled(true);
  if (!recorder.record) return "refused";
  const files = $.NSFileManager.defaultManager;
  const end = Date.now() + ${SECONDS * 1000};
  let loudest = -160;
  while (Date.now() < end && files.fileExistsAtPath(argv[1])) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1));
    recorder.updateMeters;
    loudest = Math.max(loudest, recorder.peakPowerForChannel(0));
  }
  recorder.stop;
  return loudest < -100 ? "silent" : "";
}`;

function command(file: string, go: string): { cmd: string[] } | null {
  if (mac) return { cmd: ["/usr/bin/osascript", "-l", "JavaScript", "-e", RECORD, file, go] };
  if (windows) return powershell(WINDOWS_RECORD, { AGENTDM_OUT: file, AGENTDM_GO: go, AGENTDM_SECONDS: String(SECONDS) });
  const find = (name: string) => Bun.which(name, { PATH: process.env.PATH });
  const [rec, ffmpeg] = [find("rec"), find("ffmpeg")];
  if (rec) return { cmd: [rec, "-q", "-c", "1", "-r", "16000", file, "trim", "0", String(SECONDS)] };
  if (ffmpeg) return { cmd: [ffmpeg, "-loglevel", "quiet", "-f", "alsa", "-i", "default", "-t", String(SECONDS), "-ac", "1", "-ar", "16000", file] };
  return null;
}

type Live = { session: Session; child: Bun.Subprocess<"ignore", "pipe", "ignore">; file: string; go: string };
let live: Live | null = null;
let starting = false;
let guarded = false;

export const dictating = (): boolean => live !== null;

/** Speech joins the text at the caret, with one space where it is needed. */
export function speak(box: Edit, spoken: string): Edit {
  const before = box.text.slice(0, box.at);
  const after = box.text.slice(box.at);
  const next = insert(box, (before && !/\s$/.test(before) ? " " : "") + spoken);
  return after && !/^\s/.test(after) ? { text: `${next.text.slice(0, next.at)} ${after}`, at: next.at } : next;
}

/** Starts listening, or stops and writes what was said into the box. Nothing is sent as a message. */
export async function toggleDictation(session: Session): Promise<void> {
  if (live) return finish(live);
  if (starting) return;
  starting = true;
  const { model } = session;
  try {
    const { on, saved } = await model.api.voice();
    if (!on) return askVoiceKey(model, { why: saved ? "The saved key no longer works. Paste a new one." : "", then: { label: "Save and start talking", run: () => toggleDictation(session) } });
    if (!model.panes.includes(session)) return;
    const file = join(tempDir(), `${randomUUID()}.${mac ? "m4a" : "wav"}`);
    const go = `${file}.go`;
    const recorder = command(file, go);
    if (!recorder) throw new Notice("Voice needs rec or ffmpeg on this computer.");
    if (!guarded) process.once("exit", () => live?.child.kill("SIGKILL"));
    guarded = true;
    writeFileSync(go, "", { mode: 0o600 });
    const child = Bun.spawn({ ...recorder, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: (SECONDS + 10) * 1000, killSignal: "SIGKILL" });
    const mine: Live = (live = { session, child, file, go });
    void child.exited.then(() => finish(mine)); // the time is up, or it could not record
    model.say("Listening. Do the same again to stop.");
  } catch (error) {
    model.say(describe(error), true);
  } finally {
    starting = false;
  }
}

async function finish(mine: Live): Promise<void> {
  if (live !== mine) return;
  live = null;
  const { session, child, file, go } = mine;
  const { model } = session;
  const gone = () => !model.panes.includes(session);
  try {
    model.say("Turning your speech into text…");
    rmSync(go, { force: true });
    if (!mac && !windows) child.kill("SIGINT"); // both tools then finish the file
    await Promise.race([child.exited, Bun.sleep(5000)]);
    child.kill("SIGKILL");
    const refused = (await new Response(child.stdout).text()).trim();
    const audio = existsSync(file) ? await Bun.file(file).bytes() : new Uint8Array();
    rmSync(file, { force: true });
    if (gone()) return model.say("");
    if (((mac || windows) && refused) || audio.length < 1000) throw new Notice(NO_SOUND);
    await write(session, audio);
  } catch (error) {
    model.say(describe(error), true);
  } finally {
    rmSync(file, { force: true });
    rmSync(go, { force: true });
  }
}

/** Puts what was said into the box. A refused key asks for another and then uses the same recording. */
async function write(session: Session, audio: Uint8Array): Promise<void> {
  const { model } = session;
  const gone = () => !model.panes.includes(session);
  try {
    model.say("Turning your speech into text…");
    const spoken = (await model.api.transcribe(audio, mac ? "audio/mp4" : "audio/wav")).trim();
    if (gone()) return model.say("");
    if (spoken) session.setBox(speak(session.box, spoken));
    model.say(spoken ? "" : "No words were heard.", !spoken);
  } catch (error) {
    if (!(error instanceof ApiError && error.code === "voice_off")) return model.say(describe(error), true);
    model.say("");
    askVoiceKey(model, { why: `${error.message} What you said is kept.`, then: { label: "Save and write what I said", run: () => write(session, audio) } });
  }
}
