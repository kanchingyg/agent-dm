import { describe, expect, it } from "vitest";
import { appendTranscript, composeAtCaret, defaultSpeechLang, finalizeAtCaret } from "../src/voice-text";

describe("defaultSpeechLang", () => {
  it("falls back to en-US", () => {
    expect(defaultSpeechLang(undefined)).toBe("en-US");
    expect(defaultSpeechLang("")).toBe("en-US");
  });
  it("keeps locale tags", () => {
    expect(defaultSpeechLang("es-AR")).toBe("es-AR");
  });
});

describe("composeAtCaret", () => {
  it("inserts at caret with spacing", () => {
    expect(composeAtCaret("hola", "mundo", "qué", " tal")).toBe("hola qué tal mundo");
  });
  it("avoids double spaces", () => {
    expect(composeAtCaret("hola ", "", "adiós", "")).toBe("hola adiós");
    expect(composeAtCaret("", " tail", "head", "")).toBe("head tail");
  });
  it("returns unchanged when nothing spoken", () => {
    expect(composeAtCaret("ab", "cd", "", "")).toBe("abcd");
  });
});

describe("finalizeAtCaret", () => {
  it("drops interim", () => {
    expect(finalizeAtCaret("a ", " z", "done")).toBe("a done z");
  });
});

describe("appendTranscript", () => {
  it("joins chunks", () => {
    expect(appendTranscript("Hello", "world")).toBe("Hello world");
    expect(appendTranscript("", "solo")).toBe("solo");
    expect(appendTranscript("ya ", "no")).toBe("ya no");
  });
  it("skips empty chunks", () => {
    expect(appendTranscript("keep", "  ")).toBe("keep");
  });
});