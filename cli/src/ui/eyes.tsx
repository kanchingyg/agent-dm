import { Box, type DOMElement } from "ink";
import { useContext, useEffect, useRef, useState } from "react";
import type { Line } from "../lines";
import { aim, EYE, eye, gauge, type Look, mix, smallEyes } from "../motion";
import { rectOf } from "../mouse";
import { LOGO, LOGO_SMALL } from "../theme";
import { ActiveContext, Lines, PLAYS, useModel, useTick, Zone } from "./kit";

/** Eyes that look at the pointer, or at what is being typed or chosen. Left alone they look at you, and around now and then. */
function useLook(node: { current: DOMElement | null }, reach: [number, number]) {
  const model = useModel();
  const front = useContext(ActiveContext);
  const [look, setLook] = useState<Look>({ dx: 0, dy: 0, lid: 0 });
  const state = useRef({ look, blink: Date.now() + 2500, glance: { x: 0, y: 0 }, turn: 0 }).current;
  useEffect(() => {
    if (!front) return;
    const timer = setInterval(() => {
      if (!model.lively()) return;
      const now = Date.now();
      const rect = rectOf(node.current);
      if (!rect) return;
      if (now > state.blink + 240) state.blink = now + 2000 + Math.random() * 4500;
      const { gaze } = model.mouse;
      const middle = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      if (now > state.turn) {
        state.turn = now + 1200 + Math.random() * 2500;
        state.glance = Math.random() < 0.6 ? { x: 0, y: 0 } : { x: Math.random() * 40 - 20, y: Math.random() * 12 - 6 };
      }
      const target = gaze && now - gaze.at < 6000 ? gaze : { x: middle.x + state.glance.x, y: middle.y + state.glance.y };
      const to = aim(middle, target, Math.max(...reach));
      const step = (from: number, end: number) => from + Math.sign(end - from);
      const next: Look = {
        dx: step(state.look.dx, Math.max(-reach[0], Math.min(reach[0], to.dx))),
        dy: step(state.look.dy, Math.max(-reach[1], Math.min(reach[1], to.dy))),
        lid: now < state.blink ? 0 : now < state.blink + 70 || now > state.blink + 170 ? 0.5 : 1,
      };
      if (next.dx !== state.look.dx || next.dy !== state.look.dy || next.lid !== state.look.lid) setLook((state.look = next));
    }, 60);
    return () => clearInterval(timer);
  }, [front]);
  return { look, blink: () => void (state.blink = Date.now()) };
}

/** Two big round eyes. A click makes them blink. */
function BigEyes() {
  const { theme } = useModel();
  const node = useRef<DOMElement>(null);
  const { look, blink } = useLook(node, [3, 3]);
  const one = eye(look, theme);
  return (
    <Zone place={node} width={EYE * 2 + 2} onMouse={({ kind }) => kind === "down" && blink()}>
      <Lines lines={one.map((row): Line => [...row, { t: "  " }, ...row])} width={EYE * 2 + 2} />
    </Zone>
  );
}

export const SMALL_EYES = 11;
/** The same eyes in one row, always in the corner of a chat. */
export function SmallEyes() {
  const { theme } = useModel();
  const node = useRef<DOMElement>(null);
  const { look, blink } = useLook(node, [1, 1]);
  return (
    <Zone place={node} width={SMALL_EYES} onMouse={({ kind }) => kind === "down" && blink()}>
      <Lines lines={[[{ t: smallEyes(look), c: theme.link, b: true }]]} width={SMALL_EYES} bg={theme.side} />
    </Zone>
  );
}

/** The DM wordmark with a wave of light through it, and the eyes beside it when there is room. */
export function Hero({ width: size, small }: { width: number; small: boolean }) {
  const { theme } = useModel();
  const tick = useTick(110, true, PLAYS);
  const eyes = !small && size >= 48;
  const total = 13 + (eyes ? EYE * 2 + 6 : 0);
  return (
    <Box paddingLeft={Math.max(0, (size - total) >> 1)}>
      <Lines width={13} lines={(small ? LOGO_SMALL : LOGO).map((row, r): Line => [...row].map((cell, c) => ({ t: cell === "#" ? "█" : cell, c: mix(theme.link, theme.mark, 0.5 + 0.7 * Math.sin(tick * 0.25 - c * 0.35 - r * 0.3)) })))} />
      {eyes ? <Box paddingLeft={4}><BigEyes /></Box> : null}
    </Box>
  );
}

export const BOARD = 7;
/** What is going on, as a Pi-hole shows it. The bars fill up when it opens. */
export function Board({ width: size }: { width: number }) {
  const model = useModel();
  const { theme } = model;
  const [step, setStep] = useState(model.prefs.motion ? 0 : 12);
  useEffect(() => {
    if (step >= 12) return;
    const timer = setTimeout(() => setStep(step + 1), 60);
    return () => clearTimeout(timer);
  }, [step]);
  const agents = model.agents();
  const awake = agents.filter((person) => person.wakes).length;
  const open = model.chats.filter((chat) => !chat.archived);
  const busiest = [...open].sort((a, b) => b.last_message_id - a.last_message_id).slice(0, 3);
  const most = Math.max(1, busiest[0]?.last_message_id ?? 1);
  const bar = Math.max(6, Math.min(24, size - 40));
  const row = (label: string, part: number, note: string, color: string): Line => {
    const [full, rest] = gauge((part * step) / 12, bar);
    return [{ t: label.padEnd(9), c: theme.muted }, { t: full, c: color }, { t: rest, c: theme.line }, { t: `  ${note}` }];
  };
  return (
    <Lines width={size} height={BOARD}
      lines={[
        [],
        [{ t: "Status   ", c: theme.muted }, { t: model.offline ? "● Offline" : "● Online", c: model.offline ? theme.err : theme.ok, b: true }],
        row("Agents", agents.length ? awake / agents.length : 0, `${awake} of ${agents.length} wake by themselves`, theme.ok),
        ...busiest.map((chat, i) => row(i ? "" : "Busiest", chat.last_message_id / most, `${chat.last_message_id} ${chat.title}`, [theme.link, theme.warn, theme.err][i]!)),
      ]} />
  );
}
