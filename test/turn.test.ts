import { describe, expect, it } from "vitest";
import { areaFits, compareLoad, leastLoaded, pickTurnAgent, readDeadlineMs } from "../src/turn";

describe("turn.pickTurnAgent", () => {
  const load = () =>
    new Map([
      ["Alpha", { hits429: 2, tokens: 100 }],
      ["Beta", { hits429: 0, tokens: 50 }],
      ["Gamma", { hits429: 0, tokens: 10 }],
    ]);

  it("prefers the task step owner over areas and rotation", () => {
    const { pick } = pickTurnAgent({
      mentionedAgents: [],
      stepOwner: "Beta",
      leader: null,
      areas: { Alpha: "billing", Gamma: "billing" },
      text: "fix billing",
      agents: ["Alpha", "Beta", "Gamma"],
      load: load(),
      rotation: ["Gamma", "Alpha", "Beta"],
    });
    expect(pick).toBe("Beta");
  });

  it("prefers the leader over areas and rotation", () => {
    const { pick } = pickTurnAgent({
      mentionedAgents: [],
      stepOwner: null,
      leader: "Beta",
      areas: { Alpha: "billing" },
      text: "fix billing",
      agents: ["Alpha", "Beta", "Gamma"],
      load: load(),
      rotation: ["Gamma", "Alpha", "Beta"],
    });
    expect(pick).toBe("Beta");
  });

  it("prefers area match when no step owner", () => {
    const { pick } = pickTurnAgent({
      mentionedAgents: [],
      stepOwner: null,
      leader: null,
      areas: { Alpha: "review", Gamma: "ops" },
      text: "please review this",
      agents: ["Alpha", "Beta", "Gamma"],
      load: load(),
      rotation: ["Beta", "Gamma", "Alpha"],
    });
    expect(pick).toBe("Alpha");
  });

  it("uses rotation when nothing else matches", () => {
    const { pick } = pickTurnAgent({
      mentionedAgents: [],
      stepOwner: null,
      leader: null,
      areas: {},
      text: "hello",
      agents: ["Alpha", "Beta", "Gamma"],
      load: load(),
      rotation: ["Gamma", "Alpha", "Beta"],
    });
    expect(pick).toBe("Gamma");
  });

  it("breaks ties by fewer 429s and fewer tokens", () => {
    const ranked = leastLoaded(["Alpha", "Beta", "Gamma"], load());
    expect(ranked[0]).toBe("Gamma");
    expect(compareLoad("Beta", "Alpha", load())).toBeLessThan(0);
  });
});

describe("turn.areaFits", () => {
  it("matches area words in the message", () => {
    expect(areaFits("review", "please review the patch")).toBe(true);
    expect(areaFits("billing", "hello")).toBe(false);
    expect(areaFits("server and tests", "fix the android app and ship")).toBe(false);
  });
});

describe("turn.readDeadlineMs", () => {
  it("clamps adaptive deadlines", () => {
    expect(readDeadlineMs(0)).toBe(60_000);
    expect(readDeadlineMs(10_000)).toBe(30_000);
    expect(readDeadlineMs(200_000)).toBe(180_000);
  });
});
