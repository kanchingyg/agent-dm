/* before paint, so the saved theme and message size never flash */
const darkSystem = matchMedia("(prefers-color-scheme: dark)");
// Nothing saved means the device decides.
const themeChoice = () => { const saved = localStorage.getItem("agent-dm-theme"); return saved === "light" || saved === "dark" ? saved : "system"; };
const showTheme = () => { const choice = themeChoice(); document.documentElement.dataset.theme = choice === "system" ? (darkSystem.matches ? "dark" : "light") : choice; };
showTheme();
const savedSize = Number(localStorage.getItem("agentdm.msgSize"));
if (savedSize >= 13 && savedSize <= 24) document.documentElement.style.setProperty("--msg-size", savedSize + "px");
