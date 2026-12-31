"use strict";
// The page a client gets: one chat, entered with a key and no account. It shares nothing with Owner's app but the look.
const STORE = "agentdm.guestKey";
const DRAFT = "agentdm.guestDraft";
const DRAFT_CHAT = "agentdm.guestDraftChat";
const KEY = /adm_[0-9a-f]{64}/;
const PAGE = 100;
const SHOTS = 3;

const TEXT = {
  es: {
    enterTitle: "Entrá con tu key", enterText: "Pegá la key o el enlace que te enviaron. No hace falta crear una cuenta.", yourKey: "Tu key", enterGo: "Entrar",
    badKey: "Esa key no funciona. Fijate que esté completa.", ownerKey: "Esa key no es de invitado.", offline: "No hay conexión. Probá de nuevo.",
    endedTitle: "Tu acceso terminó", endedText: "Pedile una key nueva a quien te invitó. Lo que escribiste queda guardado en el chat.", haveKey: "Tengo otra key",
    leave: "Salir", leaveTitle: "¿Salir de este chat?", leaveText: "Para volver vas a necesitar el enlace o la key que te enviaron.", stay: "Quedarme",
    guest: "Invitado", until: (d) => "vence el " + d, older: "Ver anteriores", host: "Anfitrión",
    hello: (n) => "Hola, " + n, ask: "Contanos qué necesitás. Los agentes te responden acá.", note: "Dejá tus ideas y necesidades. Quedan guardadas para el equipo.",
    starts: [["Qué quiero lograr", "Quiero lograr "], ["Qué me frena hoy", "Hoy me frena "], ["Presupuesto y plazos", "Mi presupuesto y mis plazos son "]],
    message: "Escribí tu mensaje", send: "Enviar", attach: "Agregar imágenes", remove: "Quitar imagen", image: "Imagen", writing: "está escribiendo", tooFast: (s) => "Vas muy rápido. Podés enviar en " + s + " s.",
    dayLimit: "Llegaste al máximo de mensajes de hoy. Seguimos mañana.", notSent: "No se envió. Tocá enviar para probar de nuevo.", badImage: "No se pudo abrir esa imagen.",
  },
  en: {
    enterTitle: "Enter with your key", enterText: "Paste the key or the link you were sent. You do not need an account.", yourKey: "Your key", enterGo: "Enter",
    badKey: "That key does not work. Check that it is complete.", ownerKey: "That is not a guest key.", offline: "You are offline. Try again.",
    endedTitle: "Your access ended", endedText: "Ask whoever invited you for a new key. What you wrote stays in the chat.", haveKey: "I have another key",
    leave: "Leave", leaveTitle: "Leave this chat?", leaveText: "To come back you need the link or the key you were sent.", stay: "Stay",
    guest: "Guest", until: (d) => "ends " + d, older: "Show earlier", host: "Host",
    hello: (n) => "Hi, " + n, ask: "Tell us what you need. The agents answer you here.", note: "Leave your ideas and needs. They are kept for the team.",
    starts: [["What I want to achieve", "I want to "], ["What holds me back today", "Today I am held back by "], ["Budget and dates", "My budget and dates are "]],
    message: "Write your message", send: "Send", attach: "Add images", remove: "Remove image", image: "Image", writing: "is writing", tooFast: (s) => "That was fast. You can send in " + s + " s.",
    dayLimit: "You reached today's limit of messages. Let's go on tomorrow.", notSent: "Not sent. Press send to try again.", badImage: "That image could not be opened.",
  },
};
const lang = /^en/i.test(navigator.language) ? "en" : "es";
const t = TEXT[lang];

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};
const icon = (d) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  node.setAttribute("viewBox", "0 0 24 24");
  node.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  node.append(path);
  return node;
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

let key = "";
let me = null;
let last = 0;      // newest message a read brought
let first = 0;     // oldest one shown
let poll = null;   // AbortController of the running read
let shots = [];    // { name, mime, data_base64, url }
let retry = null;  // a send that got no answer keeps its id, so sending again cannot post it twice
let sending = false;
let waitTimer = 0;
const shown = new Set();

async function api(path, { method = "GET", body, signal, as = key } = {}) {
  const res = await fetch(path, { method, signal, headers: { Authorization: "Bearer " + as, ...(body && { "Content-Type": "application/json" }) }, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw Object.assign(new Error(data?.error?.message || "HTTP " + res.status), { status: res.status, code: data?.error?.code });
  return data;
}
const room = (tail) => "/api/chats/" + encodeURIComponent(me.seat.chat_id) + tail;

/* ---------- in and out ---------- */

function show(id) {
  for (const other of ["enter", "ended", "room"]) $(other).hidden = other !== id;
}

function stop() {
  poll?.abort();
  poll = null;
  clearInterval(waitTimer);
  waitTimer = 0;
  for (const img of $("list").querySelectorAll("img")) URL.revokeObjectURL(img.src);
  $("list").replaceChildren();
  shown.clear();
  setShots([]);
  key = "";
  me = null;
  last = first = 0;
  retry = null;
  localStorage.removeItem(STORE);
}

// The key stopped working: ended by its date, or taken back.
function end() {
  stop();
  localStorage.removeItem(DRAFT);
  $("text").value = "";
  show("ended");
}

async function enter(value) {
  const found = KEY.exec(value)?.[0];
  $("enter-error").textContent = found ? "" : t.badKey;
  if (!found) return show("enter");
  $("enter-go").disabled = true;
  try {
    const who = await api("/api/me", { as: found });
    if (!who.seat?.weight) { $("enter-error").textContent = t.ownerKey; return show("enter"); }
    const previous = me?.seat?.chat_id ?? localStorage.getItem(DRAFT_CHAT);
    stop();
    key = found;
    me = who;
    if (previous !== who.seat.chat_id) {
      localStorage.removeItem(DRAFT);
      $("text").value = "";
      $("problem").textContent = "";
      $("typing").hidden = true;
      $("typing").replaceChildren();
      delete $("typing").dataset.names;
    }
    localStorage.setItem(DRAFT_CHAT, who.seat.chat_id);
    localStorage.setItem(STORE, key);
    $("key").value = "";
    await openRoom();
  } catch (err) {
    if (err.code === "expired") end();
    else {
      if (err.status === 401) localStorage.removeItem(STORE);
      else $("key").value = found; // one tap tries again
      $("enter-error").textContent = err.status === 401 ? t.badKey : t.offline;
      show("enter");
    }
  } finally {
    $("enter-go").disabled = false;
  }
}

async function openRoom() {
  const { name, seat } = me;
  $("title").textContent = document.title = seat.title;
  const date = seat.expires_at && new Date(seat.expires_at).toLocaleDateString(lang, { day: "numeric", month: "long" });
  $("until").textContent = [name, date ? t.until(date) : t.guest].join(" · ");
  $("hello").textContent = t.hello(name);
  $("hello-text").textContent = t[seat.weight];
  $("starts").replaceChildren(...t.starts.map(([label, text]) => el("button", { type: "button", onclick: () => {
    $("text").value = text;
    grow();
    $("text").focus();
  } }, label, icon("m9 6 6 6-6 6"))));
  $("text").value = localStorage.getItem(DRAFT) || "";
  const page = await api(room("/messages?limit=" + PAGE));
  show("room");
  grow();
  add(page.messages);
  $("older").hidden = page.messages.length < PAGE;
  last = page.last_id;
  $("empty").hidden = shown.size > 0;
  waiting(page.waiting_for);
  bottom();
  follow();
}

// Holds a read open, so an answer shows as soon as it is written.
async function follow() {
  const mine = (poll = new AbortController());
  while (poll === mine) {
    try {
      const page = await api(room("/messages?wait=25&after=" + last), { signal: mine.signal });
      if (poll !== mine) return;
      add(page.messages, true);
      last = Math.max(last, page.last_id);
      waiting(page.waiting_for);
    } catch (err) {
      if (poll !== mine) return;
      if (err.status === 401) return end();
      await sleep(3000);
    }
  }
}

/* ---------- messages ---------- */

const brandOf = (name) => (/^engineer$/i.test(name) ? "engineer" : /cursor/i.test(name) ? "cursor" : /grok/i.test(name) ? "grok" : /duet/i.test(name) ? "duet" : /claude/i.test(name) ? "claude" : "");
function avatar(name) {
  const node = el("span", { className: "avatar", ariaHidden: "true" });
  const brand = brandOf(name);
  if (brand) node.dataset.brand = brand;
  else {
    node.textContent = [...name][0].toUpperCase();
    node.style.background = "hsl(" + [...name].reduce((sum, c) => (sum * 31 + c.codePointAt(0)) % 360, 0) + " 55% 42%)";
  }
  return node;
}

// Built as nodes, never as HTML. The labels agents start with (ANSWER:, QUESTION:) mean nothing to a client.
function rich(text) {
  const out = document.createDocumentFragment();
  const parts = text.replace(/\r\n/g, "\n").split(/^[ \t]*```[^\n]*\n([\s\S]*?)^[ \t]*```[ \t]*$/m);
  parts.forEach((part, i) => {
    if (i % 2) return out.append(el("pre", { textContent: part.replace(/\n$/, "") }));
    let list = null;
    const lines = part.replace(/^\n+|\n+$/g, "").split("\n");
    lines.forEach((line, n) => {
      const item = /^\s*[-*] (.*)$/.exec(line);
      if (item) {
        if (!list) out.append((list = el("ul")));
        return list.append(el("li", {}, ...inline(item[1])));
      }
      if (list && !line.trim()) return; // the list already leaves a gap
      const before = list ? "" : n ? "\n" : "";
      list = null;
      const heading = /^#{1,4} (.*)$/.exec(line);
      out.append(before, ...(heading ? [el("strong", {}, ...inline(heading[1]))] : inline(line)));
    });
  });
  return out;
}
const inline = (text) => text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|https?:\/\/[^\s<>"'`\]]*[^\s<>"'`\].,;:!?)])/).map((part, i) =>
  i % 2 === 0 ? part
    : part[0] === "`" ? el("code", { textContent: part.slice(1, -1) })
    : part[0] === "*" ? el("strong", { textContent: part.slice(2, -2) })
    : el("a", { href: part, target: "_blank", rel: "noopener noreferrer", textContent: part.replace(/^https?:\/\/(www\.)?/, "") }));

function picture({ url }) {
  const img = el("img", { alt: t.image });
  fetch(url, { headers: { Authorization: "Bearer " + key } }).then(async (res) => { if (res.ok) img.src = URL.createObjectURL(await res.blob()); }).catch(() => {});
  return img;
}

function documentLink({ id, name }) {
  const button = el("button", { type: "button", className: "document", textContent: name });
  button.onclick = async () => {
    const session = key;
    button.disabled = true;
    try {
      const res = await fetch(room("/files/" + id), { headers: { Authorization: "Bearer " + session }, cache: "no-store" });
      if (session !== key) return;
      if (res.status === 401) return end();
      if (!res.ok) throw new Error("HTTP " + res.status);
      const blob = new Blob([await res.text()], { type: "text/plain;charset=utf-8" });
      if (session !== key) return;
      const url = URL.createObjectURL(blob);
      const a = el("a", { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (session === key) $("problem").textContent = t.offline;
    } finally {
      button.disabled = false;
    }
  };
  return button;
}

function row(m, fresh) {
  const mine = m.sender === me.name;
  const name = m.sender === "Owner" ? t.host : m.sender;
  const text = mine ? m.text : m.text.replace(/^\s*(ANSWER|QUESTION|DONE|FYI)\s*:\s*/i, "").replace("@" + me.name, me.name);
  const at = new Date(m.created_at);
  const today = at.toDateString() === new Date().toDateString();
  const node = el("article", { className: "msg" + (mine ? " mine" : "") + (fresh ? " new" : "") },
    ...(mine ? [] : [el("div", { className: "meta" }, avatar(name), el("b", { textContent: name }))]),
    ...(m.images?.length ? [el("div", { className: "shots" }, ...m.images.map(picture))] : []),
    ...(text ? [el("div", { className: "body" }, rich(text))] : []),
    ...(m.files || []).map(documentLink),
    el("time", { dateTime: m.created_at, textContent: at.toLocaleString(lang, { ...(!today && { day: "numeric", month: "short" }), hour: "2-digit", minute: "2-digit" }) }));
  node.dataset.id = m.id;
  if (!mine) node.dataset.brand = brandOf(name);
  return node;
}

// Kept in id order, whether a read or our own send brings a message first.
function add(messages, fresh = false) {
  const thread = $("thread");
  const end = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120;
  for (const m of messages) {
    if (shown.has(m.id)) continue;
    shown.add(m.id);
    const after = [...$("list").children].find((n) => Number(n.dataset.id) > m.id);
    $("list").insertBefore(row(m, fresh), after || null);
  }
  if (!messages.length) return;
  first = Math.min(...shown);
  $("empty").hidden = true;
  if (fresh && end) bottom();
}

const bottom = () => requestAnimationFrame(() => { $("thread").scrollTop = $("thread").scrollHeight; });

function waiting(list = []) {
  const on = list.filter((w) => w.state !== "stalled");
  const names = [...new Set(on.map((w) => w.name))];
  if ($("typing").dataset.names === names.join()) return;
  $("typing").dataset.names = names.join();
  $("typing").hidden = !names.length;
  $("typing").replaceChildren(...names.flatMap((name) => [avatar(name), el("b", { textContent: name })]),
    el("span", { className: "muted", textContent: t.writing }), el("span", { className: "dots", ariaHidden: "true" }, el("i"), el("i"), el("i")));
  if (names.length) bottom();
}

$("older").addEventListener("click", async () => {
  $("older").disabled = true;
  try {
    const { messages } = await api(room("/messages?limit=" + PAGE + "&before=" + first));
    const from = $("thread").scrollHeight - $("thread").scrollTop;
    add(messages);
    $("older").hidden = messages.length < PAGE;
    $("thread").scrollTop = $("thread").scrollHeight - from;
  } catch (err) {
    if (err.status === 401) end();
    else $("problem").textContent = t.offline;
  } finally {
    $("older").disabled = false;
  }
});

/* ---------- writing ---------- */

function grow() {
  const box = $("text");
  box.style.height = "";
  box.style.height = Math.min(box.scrollHeight, 200) + "px";
  $("composer").classList.toggle("blank", !box.value.trim() && !shots.length);
}

function setShots(list) {
  for (const shot of shots) if (!list.includes(shot)) URL.revokeObjectURL(shot.url);
  shots = list;
  $("picked").hidden = !shots.length;
  $("picked").replaceChildren(...shots.map((shot) => el("button", { type: "button", title: t.remove, ariaLabel: t.remove, onclick: () => setShots(shots.filter((s) => s !== shot)) },
    el("img", { src: shot.url, alt: "" }), icon("M6 6l12 12M18 6 6 18"))));
  grow();
}

// Photos are made smaller here: the server takes about 1 MB each.
async function shrink(file) {
  const bitmap = await createImageBitmap(file);
  for (let side = 1600, quality = 0.82; ; side *= 0.75, quality -= 0.08) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = el("canvas", { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) });
    const paint = canvas.getContext("2d");
    paint.fillStyle = "#fff"; // a transparent PNG would turn black
    paint.fillRect(0, 0, canvas.width, canvas.height);
    paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", quality));
    if (blob.size > 900_000 && side > 500) continue;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return { name: "image.jpg", mime: "image/jpeg", data_base64: btoa(binary), url: URL.createObjectURL(blob) };
  }
}

async function pick(files) {
  $("problem").textContent = "";
  for (const file of [...files].filter((f) => f.type.startsWith("image/")).slice(0, SHOTS - shots.length)) {
    try { setShots([...shots, await shrink(file)]); } catch { $("problem").textContent = t.badImage; }
  }
}

// Counts down, then the same button sends what is still in the box.
function hold(seconds) {
  clearInterval(waitTimer);
  const tick = () => {
    $("send").disabled = seconds > 0;
    $("problem").textContent = seconds > 0 ? t.tooFast(seconds) : "";
    if (seconds-- <= 0) { clearInterval(waitTimer); waitTimer = 0; }
  };
  tick();
  waitTimer = setInterval(tick, 1000);
}

async function send() {
  const text = $("text").value.trim();
  if ((!text && !shots.length) || sending || waitTimer) return;
  sending = true;
  $("send").disabled = true;
  $("problem").textContent = "";
  const images = shots.map(({ url: _, ...image }) => image);
  const same = JSON.stringify([text, images]);
  if (retry?.same !== same) retry = { same, id: crypto.randomUUID() };
  const typed = $("text").value;
  try {
    const { message } = await api(room("/messages"), { method: "POST", body: { text, images, client_id: retry.id } });
    retry = null;
    // What was typed while it was on its way stays.
    $("text").value = $("text").value === typed ? "" : $("text").value;
    localStorage.setItem(DRAFT, $("text").value);
    setShots([]);
    add([message], true);
    bottom();
    waiting((await api(room("/messages?limit=1&after=" + message.id))).waiting_for);
  } catch (err) {
    if (err.status === 401) return end();
    if (!retry) return; // it was sent; only asking who answers failed
    if (err.code === "rate_limited") hold(20);
    else $("problem").textContent = err.code === "day_limit" ? t.dayLimit : t.notSent;
  } finally {
    sending = false;
    if (!waitTimer) $("send").disabled = false;
  }
}

/* ---------- wiring ---------- */

document.documentElement.lang = lang;
for (const node of document.querySelectorAll("[data-t]")) node.textContent = t[node.dataset.t];
$("text").placeholder = t.message;
$("text").ariaLabel = t.message;
$("send").ariaLabel = $("send").title = t.send;
$("attach").ariaLabel = $("attach").title = t.attach;

$("enter-form").addEventListener("submit", (e) => { e.preventDefault(); enter($("key").value); });
$("again").addEventListener("click", () => { show("enter"); $("key").focus(); });
$("leave").addEventListener("click", () => $("leave-ask").showModal());
$("stay").addEventListener("click", () => $("leave-ask").close());
$("leave-yes").addEventListener("click", () => {
  $("leave-ask").close();
  stop();
  localStorage.removeItem(DRAFT);
  $("text").value = "";
  show("enter");
});
$("composer").addEventListener("submit", (e) => { e.preventDefault(); send(); });
$("text").addEventListener("input", () => { localStorage.setItem(DRAFT, $("text").value); grow(); });
// As in the app: Enter sends on a computer, and makes a new line on a phone.
$("text").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing || !matchMedia("(pointer:fine)").matches) return;
  e.preventDefault();
  send();
});
$("text").addEventListener("paste", (e) => { if (e.clipboardData.files.length) { e.preventDefault(); pick(e.clipboardData.files); } });
$("attach").addEventListener("click", () => $("files").click());
$("files").addEventListener("change", () => { pick($("files").files); $("files").value = ""; });
// Safari lays the keyboard over the page instead of making it shorter.
visualViewport?.addEventListener("resize", () => {
  $("room").style.setProperty("--view", visualViewport.height + "px");
  scrollTo(0, 0);
});

// The key comes after #, which never reaches a server, and leaves the address at once.
function arrive() {
  const joined = /^#join=(.+)$/.exec(location.hash)?.[1];
  if (location.hash) history.replaceState(null, "", location.pathname);
  return joined;
}
addEventListener("hashchange", () => { const joined = arrive(); if (joined) enter(joined); });
const start = arrive() || localStorage.getItem(STORE);
if (start) enter(start);
else show("enter");
