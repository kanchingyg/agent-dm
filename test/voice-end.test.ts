import { describe, expect, it } from "vitest";
import { composeAtCaret } from "../src/voice-text";
import appJs from "../public/app.js?raw";

const keepBlock = appJs.match(/\/\* voice-stop-keep-start \*\/([\s\S]*?)\/\* voice-stop-keep-end \*\//)?.[1]?.trim();
const endStart = appJs.indexOf("function endVoiceSession(keepText)");
const endFn = endStart >= 0 ? appJs.slice(endStart, appJs.indexOf("function restartSpeech", endStart)) : "";

function shouldKeep(keepText: boolean, chatId: string | null, current: string | null) {
  const run = new Function("keepText", "chatId", "currentChatId", `${keepBlock}\nreturn shouldKeepComposerOnVoiceEnd(keepText, chatId, currentChatId);`) as (
    keepText: boolean,
    chatId: string | null,
    currentChatId: string | null,
  ) => boolean;
  return run(keepText, chatId, current);
}

describe("endVoiceSession in public/app.js", () => {
  it("does not clear committed then rewrite the textarea on stop", () => {
    expect(endFn).not.toMatch(/s\.committed\s*=\s*""/);
    expect(endFn).not.toContain("finalizeAtCaret(s.before");
  });

  it("keeps composer on normal stop and send abort skips rewrite", () => {
    expect(shouldKeep(true, "c1", "c1")).toBe(true);
    expect(shouldKeep(false, "c1", "c1")).toBe(false);
  });
});

describe("stop dictation preserves visible text", () => {
  it("final result stays after stop policy", () => {
    const before = "";
    const after = "";
    const committed = "hola mundo";
    const interim = "";
    const visible = composeAtCaret(before, after, committed, interim);
    expect(visible).toBe("hola mundo");
    expect(shouldKeep(true, "c1", "c1")).toBe(true);
  });

  it("interim stays after stop policy", () => {
    const visible = composeAtCaret("", "", "", "hola esto ya apareció");
    expect(visible).toBe("hola esto ya apareció");
  });
});

describe("send vs late recognition", () => {
  it("abortVoiceSession bumps epoch before send clears", () => {
    expect(appJs).toMatch(/async function send\([\s\S]*?abortVoiceSession\(\)/);
    const guard = appJs.match(/\/\* voice-guard-start \*\/([\s\S]*?)\/\* voice-guard-end \*\//)?.[1] ?? "";
    const run = new Function("session", "voiceSession", "currentId", "voiceEpoch", `${guard}\nreturn voiceLive(session);`) as (
      s: unknown,
      a: unknown,
      c: string | null,
      e: number,
    ) => boolean;
    const session = { alive: false, chatId: "c1", epoch: 0 };
    expect(run(session, null, "c1", 1)).toBe(false);
  });
});