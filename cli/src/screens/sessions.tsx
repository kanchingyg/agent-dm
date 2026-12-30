import { useMemo } from "react";
import { describe } from "../api";
import { snippet } from "../clean";
import { fileName } from "../export";
import { type Line, wrap } from "../lines";
import { markdown } from "../markdown";
import type { Model } from "../model";
import { saveFile } from "../save";
import { recordingRows } from "../setup";
import { when } from "../time";
import type { Entry, Transcript } from "../types";
import { confirm, Lines, List, Screen, Scroll, useKeys, useLoad, useModel, Waiting } from "../ui/kit";
import { showRows } from "./keys";

/** What Owner did in Claude Code and Cursor, when recording is on. */
export function openSessions(model: Model): void {
  model.push(<Sessions />);
}

const ABOUT = "Your agents here cannot see what you do in Claude Code or Cursor. Turn this on and they can: ask Duet or a Grok bot “what did I change today?” and it reads the session. Only your prompts and the replies are saved, never files or command output, and keys are blanked.";

function Sessions() {
  const model = useModel();
  const { data, error } = useLoad(model.api.transcripts);
  const setUp = () => confirm(model, "Make a new recording key? An earlier one stops working.", "Make a new key", async () =>
    showRows(model, "Record your sessions", recordingRows(model.api.origin, await model.api.recorder())));
  useKeys((input, key) => {
    if (input === "s" && !key.ctrl && !key.meta) setUp();
  });
  return (
    <Screen title="Your coding sessions" keys="Enter open · s set up recording">
      {({ width, height }) => {
        const text = [...wrap([{ t: ABOUT, c: model.theme.muted }], width), []];
        const about = height - text.length >= 5 ? text : [];
        return (
          <>
            <Lines lines={about} width={width} />
            {data ? (
              <List width={width} height={height - about.length} empty="No sessions yet. Press s, run one command, and the next one you start shows up here."
                items={data.map((t) => ({ id: t.session, title: snippet(t.started), note: [t.tool, t.place, when(t.at)].filter(Boolean).join(" · ") }))}
                onPick={(item) => model.push(<OneSession of={data.find((t) => t.session === item.id)!} />)} />
            ) : <Waiting error={error} width={width} />}
          </>
        );
      }}
    </Screen>
  );
}

const who = (entry: Entry) => (entry.role === "you" ? "You" : "Agent");

function OneSession({ of: t }: { of: Transcript }) {
  const model = useModel();
  const { data, error } = useLoad(() => model.api.transcript(t.session));
  useKeys((input, key) => {
    if (input !== "s" || key.ctrl || key.meta || !data) return;
    try {
      model.say(`Saved: ${saveFile(sessionName(t), sessionMarkdown(t, data))}`);
    } catch (error) {
      model.say(describe(error), true);
    }
  });
  return (
    <Screen title={[t.tool, t.place].filter(Boolean).join(" · ")} keys="↑↓ scroll · s save as .md" still>
      {({ width, height }) => (data ? <Entries entries={data} width={width} height={height} /> : <Waiting error={error} width={width} />)}
    </Screen>
  );
}

function Entries({ entries, width, height }: { entries: Entry[]; width: number; height: number }) {
  const model = useModel();
  const { theme, mode, people } = model;
  // A long session is slow to lay out, so scrolling must not do it again.
  const lines = useMemo(() => entries.flatMap((entry): Line[] => [
    [{ t: who(entry), b: true, c: entry.role === "you" ? theme.link : theme.accent }, { t: ` · ${when(entry.at)}`, c: theme.muted }],
    ...markdown(entry.text, width - 2, { theme, mode, names: [...people.keys()], colorOf: (name) => model.face(name).color }),
    [],
  ]), [entries, width, theme, people]);
  return <Scroll make={() => lines} width={width} height={height} end />;
}

const sessionName = (t: Transcript) => fileName([t.tool, t.place, new Date(t.at).toISOString().slice(0, 10)].filter(Boolean).join(" "));
const sessionMarkdown = (t: Transcript, entries: Entry[]) =>
  `${[`# ${t.tool}${t.place ? ` in ${t.place}` : ""}`, ...entries.map((entry) => `## ${who(entry)} · ${new Date(entry.at).toLocaleString()}\n\n${entry.text}`)].join("\n\n")}\n`;
