/* before paint, so the saved theme and message size never flash */
document.documentElement.dataset.theme = localStorage.getItem("agent-dm-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
const savedSize = Number(localStorage.getItem("agentdm.msgSize"));
if (savedSize >= 13 && savedSize <= 24) document.documentElement.style.setProperty("--msg-size", savedSize + "px");
