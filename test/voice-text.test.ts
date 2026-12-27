import { describe, expect, it } from "vitest";
import {
  absorbFinal,
  appendSegment,
  appendTranscript,
  composeAtCaret,
  createSpeechSession,
  defaultSpeechLang,
  digestSpeechResults,
  finalizeDictation,
  flushInterimToCommitted,
  interimAfterCommitted,
  resetSpeechRun,
  speechCallbackLive,
} from "../public/voice-core.mjs";

function mockResults(parts: { text: string; final?: boolean }[]) {
  return parts.map((p) => ({
    isFinal: Boolean(p.final),
    0: { transcript: p.text },
  }));
}

describe("defaultSpeechLang", () => {
  it("falls back to en-US", () => {
    expect(defaultSpeechLang(undefined)).toBe("en-US");
    expect(defaultSpeechLang("")).toBe("en-US");
  });
  it("keeps locale tags", () => {
    expect(defaultSpeechLang("es-AR")).toBe("es-AR");
  });
});

describe("appendSegment", () => {
  it("joins phrases with a space", () => {
    expect(appendSegment("primera frase", "segunda frase")).toBe("primera frase segunda frase");
  });
});

describe("absorbFinal and interimAfterCommitted", () => {
  it("extends cumulative finals", () => {
    expect(absorbFinal("hola", "hola mundo")).toBe("hola mundo");
  });
  it("strips committed prefix from cumulative interim", () => {
    expect(interimAfterCommitted("hola ", "hola esto ya")).toBe("esto ya");
  });
});

describe("composeAtCaret", () => {
  it("inserts at caret with spacing", () => {
    expect(composeAtCaret("hola", "mundo", "qué", " tal")).toBe("hola qué tal mundo");
  });
  it("returns unchanged when nothing spoken", () => {
    expect(composeAtCaret("ab", "cd", "", "")).toBe("abcd");
  });
});

describe("finalizeDictation", () => {
  it("keeps interim on stop (regression)", () => {
    expect(finalizeDictation("", "", "", "hola esto ya apareció")).toBe("hola esto ya apareció");
  });
  it("merges committed and interim", () => {
    expect(finalizeDictation("a ", " z", "done", "…")).toBe("a done … z");
  });
});

describe("digestSpeechResults", () => {
  it("spaces non-cumulative final segments", () => {
    const s = createSpeechSession("", "");
    digestSpeechResults(s, mockResults([{ text: "primera frase", final: true }]), 0);
    digestSpeechResults(s, mockResults([{ text: "primera frase", final: true }, { text: "segunda frase", final: true }]), 1);
    expect(s.committed).toBe("primera frase segunda frase");
  });

  it("handles cumulative finals on Android", () => {
    const s = createSpeechSession("", "");
    digestSpeechResults(s, mockResults([{ text: "primera frase", final: true }]), 0);
    digestSpeechResults(
      s,
      mockResults([{ text: "primera frase", final: true }, { text: "primera frase segunda frase", final: true }]),
      1,
    );
    expect(s.committed).toBe("primera frase segunda frase");
  });

  it("uses last interim only (cumulative Android)", () => {
    const s = createSpeechSession("", "");
    const results = mockResults([
      { text: "hola" },
      { text: "hola esto" },
    ]);
    digestSpeechResults(s, results, 0);
    expect(s.interim).toBe("hola esto");
    expect(s.committed).toBe("");
  });

  it("does not reprocess the same final index", () => {
    const s = createSpeechSession("", "");
    const results = mockResults([{ text: "una", final: true }]);
    digestSpeechResults(s, results, 0);
    digestSpeechResults(s, results, 0);
    expect(s.committed).toBe("una");
  });
});

describe("restart retains speech", () => {
  it("flush + reset keeps committed across recognition runs", () => {
    const s = createSpeechSession("", "");
    digestSpeechResults(s, mockResults([{ text: "hola esto ya apareció" }]), 0);
    resetSpeechRun(s);
    expect(s.committed).toBe("hola esto ya apareció");
    digestSpeechResults(s, mockResults([{ text: "más", final: true }]), 0);
    expect(s.committed).toBe("hola esto ya apareció más");
  });
});

describe("interim -> stop flow", () => {
  it("final textarea value keeps interim", () => {
    const s = createSpeechSession("pre ", " suf");
    digestSpeechResults(s, mockResults([{ text: "hola esto ya apareció" }]), 0);
    const value = finalizeDictation(s.before, s.after, s.committed, s.interim);
    expect(value).toBe("pre hola esto ya apareció suf");
  });
});

describe("speechCallbackLive", () => {
  it("ignores after chat switch", () => {
    const s = { chatId: "a", alive: true };
    expect(speechCallbackLive(s, s, "b")).toBe(false);
  });
  it("ignores detached session", () => {
    const s = { chatId: "a", alive: false };
    expect(speechCallbackLive(s, s, "a")).toBe(false);
  });
});

describe("flushInterimToCommitted", () => {
  it("moves interim into committed before restart", () => {
    const s = createSpeechSession("", "");
    s.interim = "pending";
    flushInterimToCommitted(s);
    expect(s).toEqual(expect.objectContaining({ committed: "pending", interim: "" }));
  });
});

describe("appendTranscript", () => {
  it("joins chunks", () => {
    expect(appendTranscript("Hello", "world")).toBe("Hello world");
  });
});