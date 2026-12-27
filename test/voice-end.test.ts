import { describe, expect, it } from "vitest";
import { composeAtCaret, syncDictationAnchorsFromValue } from "../src/voice-text";
import appJs from "../public/app.js?raw";

const keepBlock = appJs.match(/\/\* voice-stop-keep-start \*\/([\s\S]*?)\/\* voice-stop-keep-end \*\//)?.[1]?.trim();
const anchorBlock = appJs.match(/\/\* voice-anchor-start \*\/([\s\S]*?)\/\* voice-anchor-end \*\//)?.[1]?.trim();
const endStart = appJs.indexOf("function endVoiceSession(keepText)");
const endFn = endStart >= 0 ? appJs.slice(endStart, appJs.indexOf("function wireSpeechHandlers", endStart)) : "";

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

describe("dictation anchors", () => {
  function syncAnchor(session: Record<string, string>, value: string) {
    const run = new Function("session", "textareaValue", `${anchorBlock}\nreturn syncDictationAnchors(session, textareaValue);`) as (
      session: Record<string, string>,
      value: string,
    ) => Record<string, string>;
    return run(session, value);
  }

  it("restarts append to existing composer text", () => {
    const anchors = syncDictationAnchorsFromValue("ya dictado");
    expect(composeAtCaret(anchors.before, anchors.after, "más", "")).toBe("ya dictado más");
    const session = syncAnchor({ before: "x", after: "y", committed: "z", interim: "i" }, "ya dictado");
    expect(session).toEqual({ before: "ya dictado", after: "", committed: "", interim: "" });
  });

  it("auto-restart spins a new WebSpeech instance", () => {
    expect(appJs).toContain("function spinSpeechRestart");
    expect(appJs).toMatch(/session\.recognition = new WebSpeech\(\)/);
    expect(appJs).toContain("syncDictationAnchors(session, $(\"text\").value)");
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