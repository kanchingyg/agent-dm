import { rmSync } from "node:fs";
import { useMemo, useReducer, useRef, useState } from "react";
import { describe, Notice } from "../api";
import { decodeJpeg, decodePng, drawMarks, encodeSmall, preview, type Raster, within } from "../draw";
import { edit, type Edit, insert, type Press, press } from "../edit";
import { fit, type Line } from "../lines";
import { imageFile, keepShot, removeShot } from "../mac/media";
import { openLink } from "../mac/system";
import type { Model } from "../model";
import type { Session } from "../session";
import type { SavedMark, Shot } from "../store";
import type { MessageImage } from "../types";
import { boxLines, Lines, Screen, useKeys, useLoad, useModel, usePasted, Waiting, Zone } from "../ui/kit";

async function readImage(path: string, mime: string): Promise<Raster> {
  try {
    const bytes = await Bun.file(path).bytes();
    if (mime === "image/png") return decodePng(bytes);
    return decodeJpeg(bytes);
  } catch {
    throw new Notice("Could not open that image.");
  }
}

const useSmall = (image: Raster, width: number, height: number) => useMemo(() => within(image, width, height * 2), [image, width, height]);
const centered = (lines: Line[], picture: number, width: number): Line[] => lines.map((line) => [{ t: " ".repeat((width - picture) >> 1) }, ...line]);

/** Shows a message's images, one at a time. `reload` is passed by the folder, where f takes the image out instead of keeping it. */
export function openImage(model: Model, chatId: string, images: MessageImage[], reload?: () => Promise<void>): void {
  if (images.length) model.push(<Images chatId={chatId} images={images} reload={reload} />);
}

function Images({ chatId, images, reload }: { chatId: string; images: MessageImage[]; reload?: () => Promise<void> }) {
  const model = useModel();
  const [at, setAt] = useState(0);
  useKeys((input, key) => {
    const by = key.leftArrow ? -1 : key.rightArrow ? 1 : 0;
    if (by) setAt(Math.max(0, Math.min(images.length - 1, at + by)));
    else if (input === "f") {
      const { id } = images[at]!;
      if (reload) model.api.dropImage(chatId, id).then(() => (model.pop(), model.say("Removed from the folder."), reload())).catch((err) => model.say(describe(err), true));
      else model.api.keepImage(chatId, id).then(() => model.say("Saved to the folder."), (err) => model.say(describe(err), true));
    } else if (key.return || input === "o") {
      imageFile(model, chatId, images[at]!).then((path) => openLink(path) || model.say("Could not open that image.", true), () => model.say("Could not open that image.", true));
    }
  });
  return (
    <Screen title={images.length > 1 ? `Image ${at + 1} of ${images.length}` : images[0]!.name} keys={`Enter full size · f ${reload ? "remove from" : "save to"} folder${images.length > 1 ? " · ←→ other images" : ""}`} still>
      {(size) => <Sent key={images[at]!.id} chatId={chatId} image={images[at]!} {...size} />}
    </Screen>
  );
}

function Sent({ chatId, image, width, height }: { chatId: string; image: MessageImage; width: number; height: number }) {
  const model = useModel();
  const { data, error } = useLoad(async () => (image.mime === "image/webp" ? null : readImage(await imageFile(model, chatId, image), image.mime)));
  const previewError = image.mime === "image/webp" ? new Notice("Press Enter to open this WebP in your viewer.") : error;
  return data ? <Picture image={data} width={width} height={height} /> : <Waiting error={previewError} width={width} />;
}

function Picture({ image, width, height }: { image: Raster; width: number; height: number }) {
  const small = useSmall(image, width, height);
  const lines = useMemo(() => centered(preview(small), small.width, width), [small, width]);
  return <Lines lines={lines} width={width} height={height} />;
}

/** Numbers and boxes on an image before it is sent, with a note for each. */
export function openShot(session: Session, shot: Shot): void {
  session.model.push(<MarkUp session={session} shot={shot} />);
}

function MarkUp({ session, shot }: { session: Session; shot: Shot }) {
  const { data, error } = useLoad(() => readImage(shot.base ?? shot.path, "image/jpeg"));
  if (data) return <Marker session={session} shot={shot} image={data} />;
  return <Screen title="Mark up">{({ width }) => <Waiting error={error} width={width} />}</Screen>;
}

type Point = { x: number; y: number };
type Marking = { marks: SavedMark[]; cursor: Point; corner: Point | null; note: { at: number; box: Edit } | null; closed: boolean };

function Marker({ session, shot, image }: { session: Session; shot: Shot; image: Raster }) {
  const { model } = session;
  // Drawing a picture is slow enough for several keys to arrive before the next one, so they change this and not React's copy.
  const now = useRef<Marking>({ marks: shot.marks ?? [], cursor: { x: image.width / 2, y: image.height / 2 }, corner: null, note: null, closed: false }).current;
  const [, draw] = useReducer((count: number) => count + 1, 0);
  const set = (change: Partial<Marking>) => {
    Object.assign(now, change);
    draw();
  };
  // Numbers go on across images, so "3" means one thing in the message.
  const first = shot.marks?.[0]?.n ?? 1 + Math.max(0, ...session.shots.flatMap((other) => (other === shot ? [] : (other.marks ?? []).map((mark) => mark.n))));
  /** The mark Enter would place: a box never stretched is just a number. */
  const next = (): SavedMark => {
    const { corner, cursor, marks } = now;
    const n = first + marks.length;
    return corner && (corner.x !== cursor.x || corner.y !== cursor.y) ? { n, ...corner, x2: cursor.x, y2: cursor.y, note: "" } : { n, ...cursor, note: "" };
  };
  const place = () => set({ marks: [...now.marks, next()], corner: null, note: { at: now.marks.length, box: edit("") } });
  const type = (box: Edit) => {
    const text = box.text.slice(0, 300);
    const { at } = now.note!;
    set({ note: { at, box: { text, at: Math.min(box.at, text.length) } }, marks: now.marks.map((mark, i) => (i === at ? { ...mark, note: text } : mark)) });
  };
  const showNote = (at: number) => set({ note: now.marks[at] ? { at, box: edit(now.marks[at].note) } : null });
  const close = (before?: () => void) => {
    if (now.closed) return;
    try {
      before?.();
      now.closed = true;
      model.pop();
    } catch {
      model.say("Could not write the image.", true);
    }
  };
  const done = () => close(() => save(session, shot, image, now.marks));

  const onKey = (input: string, key: Press, width: number, small: Raster) => {
    if (key.ctrl && input === "s") return done();
    if (now.note) {
      if (key.tab) return showNote(now.note.at + (key.shift ? -1 : 1));
      if (key.return) return set({ note: null });
      const box = press(now.note.box, input.replace(/\n/g, " "), key, width);
      return box ? type(box) : undefined;
    }
    if (key.tab) return showNote(0);
    const dx = key.leftArrow || input === "H" ? -1 : key.rightArrow || input === "L" ? 1 : 0;
    const dy = key.upArrow || input === "K" ? -1 : key.downArrow || input === "J" ? 1 : 0;
    if (dx || dy) {
      const by = key.shift || input ? 6 : 1;
      const move = (from: number, step: number, max: number) => Math.min(max, Math.max(0, from + step));
      set({ cursor: { x: move(now.cursor.x, (dx * by * image.width) / small.width, image.width), y: move(now.cursor.y, (dy * by * image.height * 2) / small.height, image.height) } });
    } else if (key.return || (input === "b" && now.corner)) place();
    else if (input === "b") set({ corner: now.cursor });
    else if (input === "u") set(now.corner ? { corner: null } : { marks: now.marks.slice(0, -1) });
    else if (input === "s") done();
    else if (input === "x") close(() => removeShot(session, shot));
  };

  return (
    <Screen title="Mark up" keys={now.note ? "Enter done · Tab next note" : "s done · Enter number · b box · u undo · x remove"} still onEscape={() => (now.note || now.corner ? set({ note: null, corner: null }) : close())}>
      {(size) => <Canvas {...size} image={image} now={now} live={now.corner && next()} type={type} onKey={onKey} onPlace={(cursor) => (set({ cursor, note: null }), place())} />}
    </Screen>
  );
}

function Canvas({ width, height, image, now, live, type, onKey, onPlace }: { onPlace: (at: Point) => void; width: number; height: number; image: Raster; now: Marking; live: SavedMark | null; type: (box: Edit) => void; onKey: (input: string, key: Press, width: number, small: Raster) => void }) {
  const { theme } = useModel();
  const { marks, cursor, note } = now;
  const under = height > 20 ? 4 : 2;
  const small = useSmall(image, width, height - under);
  useKeys((input, key) => onKey(input, key, width, small));
  usePasted((text) => now.note && type(insert(now.note.box, text.trim().replace(/\s*\n\s*/g, " "))), !!note);

  const rows = marks.map((mark, i): Line => {
    const number: Line = [{ t: ` ${mark.n} `, c: "#ffffff", bg: "#d92d20", b: true }, { t: " " }];
    if (note?.at === i) return [...number, ...boxLines(note.box, width - 6, 1, { focused: true, placeholder: "Note (optional)", theme })[0]!];
    return [...number, { t: fit(mark.note, width - 6), c: theme.muted }];
  });
  const from = Math.max(0, Math.min(note?.at ?? rows.length, rows.length - under + 1));
  const hint = live ? "Move to the other corner, then Enter." : "Click or Enter places a number. b starts a box.";
  const picture = centered(preview(small, image, live ? [...marks, live] : marks, note ? undefined : cursor), small.width, width);
  return (
    <>
      <Zone onMouse={({ kind, x, y }) => {
        const at = { x: ((x - ((width - small.width) >> 1) + 0.5) * image.width) / small.width, y: ((y * 2 + 1) * image.height) / small.height };
        if (kind === "down" && at.x >= 0 && at.x <= image.width && at.y <= image.height) onPlace(at);
      }}>
        <Lines lines={picture} width={width} height={height - under} />
      </Zone>
      <Lines lines={[[], ...(live || !rows.length ? [[{ t: hint, c: theme.muted }]] : rows.slice(from, from + under - 1))]} width={width} height={under} />
    </>
  );
}

/** Draws the marks into the JPEG and writes their notes into the message, so an agent needs nothing new to read them. */
export function save(session: Session, shot: Shot, image: Raster, marks: SavedMark[]): void {
  const base = shot.base ?? shot.path;
  const lines = marks.filter((mark) => mark.note.trim()).map((mark) => `${mark.n}: ${mark.note.trim()}`).join("\n");
  const edge = Math.max(image.width, image.height);
  const next: Shot = marks.length
    ? { name: shot.name, path: keepShot(encodeSmall(drawMarks(image, marks), [0.9, 0.8, 0.65, 0.5, 0.35].map((quality) => [edge, quality]))), base, marks, lines }
    : { name: shot.name, path: base };
  if (shot.path !== base) rmSync(shot.path, { force: true });
  session.shots = session.shots.map((one) => (one === shot ? next : one));
  const { text } = session.box;
  // Marking the same image again replaces its earlier notes.
  const now = shot.lines && text.includes(shot.lines) ? text.replace(shot.lines, () => lines) : lines ? text + (text && !text.endsWith("\n") ? "\n" : "") + lines : text;
  if (now !== text) session.box = edit(now);
  session.keepDraft();
  session.model.changed();
}
