/* before paint, so the saved theme never flashes */
document.documentElement.dataset.theme = localStorage.getItem("agent-dm-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
