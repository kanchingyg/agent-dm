import { describe, expect, it } from "vitest";
import { killSession, voiceLive } from "../src/voice-guard";
// Bundled at test time so the worker sandbox can read it (fs.readFileSync cannot).
import appJs from "../public/app.js?raw";
const block = appJs.match(/\/\* voice-guard-start \*\/([\s\S]*?)\/\* voice-guard-end \*\//)?.[1]?.trim();
if (!block) throw new Error("voice-guard block missing from public/app.js");

function appVoiceLive(session: unknown, active: unknown, current: string | null, voiceEpoch = 0) {
  const run = new Function("session", "voiceSession", "currentId", "voiceEpoch", `${block}\nreturn voiceLive(session);`) as (
    session: unknown,
    voiceSession: unknown,
    currentId: string | null,
    voiceEpoch: number,
  ) => boolean;
  return run(session, active, current, voiceEpoch);
}

describe("voiceLive in public/app.js", () => {
  it("accepts active session on same chat", () => {
    const session = { alive: true, chatId: "c1", want: true, epoch: 0 };
    expect(appVoiceLive(session, session, "c1", 0)).toBe(true);
  });

  it("rejects late onresult after send epoch bump", () => {
    const session = { alive: true, chatId: "c1", want: false, epoch: 0 };
    expect(appVoiceLive(session, session, "c1", 1)).toBe(false);
  });

  it("send while recording: epoch bump + dead session blocks rewrite", () => {
    const session = { alive: false, chatId: "c1", epoch: 0 };
    expect(appVoiceLive(session, null, "c1", 1)).toBe(false);
    expect(appJs).toMatch(/abortVoiceSession\(\)/);
    expect(appJs).toMatch(/stopRecognition/);
  });

  it("does not duplicate interim into #status", () => {
    expect(appJs).not.toMatch(/\$\("status"\)\.textContent\s*=\s*interim/);
    expect(appJs).not.toMatch(/voice-hint/);
  });

  it("rejects after send abort (active cleared)", () => {
    const session = { alive: false, chatId: "c1", want: false };
    expect(appVoiceLive(session, null, "c1", 0)).toBe(false);
  });

  it("rejects late result after chat switch", () => {
    const session = { alive: true, chatId: "c1", want: true };
    expect(appVoiceLive(session, session, "c2")).toBe(false);
  });
});

describe("voiceLive module (same contract)", () => {
  it("matches send abort", () => {
    const session = { alive: true, chatId: "c1", want: true };
    killSession(session as { want: boolean; alive: boolean });
    expect(voiceLive(session, null, "c1", 0)).toBe(false);
  });
});