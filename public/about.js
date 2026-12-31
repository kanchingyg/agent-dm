"use strict";
// The page that shows what agent DM does. Loaded in <head>, so the language is set before anything is painted.

// Empty until Owner publishes the APK. Then: "https://github.com/kanchingyg/agent-dm/releases/latest/download/agent-dm.apk"
const APK = "";

const LANG = "agentdm.aboutLang";
const root = document.documentElement;
root.lang = localStorage.getItem(LANG) || (/^en/i.test(navigator.language) ? "en" : "es");

document.addEventListener("DOMContentLoaded", () => {
  const $ = (id) => document.getElementById(id);

  if (APK) for (const link of document.querySelectorAll(".apk")) {
    link.href = APK;
    link.classList.remove("soon");
    link.removeAttribute("role");
    link.removeAttribute("aria-disabled");
  }

  $("lang").addEventListener("click", () => {
    root.lang = root.lang === "en" ? "es" : "en";
    localStorage.setItem(LANG, root.lang);
  });

  const tabs = document.querySelectorAll("[data-scene]");
  for (const tab of tabs) tab.addEventListener("click", () => {
    for (const other of tabs) {
      other.setAttribute("aria-pressed", String(other === tab));
      $(other.dataset.scene).classList.toggle("on", other === tab);
    }
  });

  // The example card can be answered. A tap on the answer brings the buttons back.
  const end = $("answer");
  const buttons = [...end.children];
  for (const button of buttons) button.addEventListener("click", () => {
    const yes = button.dataset.answer === "yes";
    $("outcome").dataset.answer = button.dataset.answer;
    const again = document.createElement("button");
    again.type = "button";
    for (const [lang, text] of [["es", yes ? "✓ Sí" : "✕ No"], ["en", yes ? "✓ Yes" : "✕ No"]]) {
      again.append(Object.assign(document.createElement("span"), { lang, textContent: text }));
    }
    again.addEventListener("click", () => {
      delete $("outcome").dataset.answer;
      end.replaceChildren(...buttons);
      buttons[1].focus();
    });
    end.replaceChildren(again);
    again.focus();
  });

  const blocks = document.querySelector(".blocks");
  new IntersectionObserver(([entry], seen) => {
    if (!entry.isIntersecting) return;
    blocks.classList.add("play");
    seen.disconnect();
  }, { threshold: .4 }).observe(blocks);
});
