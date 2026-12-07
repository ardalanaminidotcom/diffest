type Theme = "system" | "light" | "dark";

function watchTheme(preference: Theme): () => void {
  const root = globalThis.document.documentElement;
  const system = globalThis.matchMedia("(prefers-color-scheme: dark)");
  function applyTheme(): void {
    const systemTheme = system.matches ? "dark" : "light";
    root.dataset.theme = preference === "system" ? systemTheme : preference;
  }

  applyTheme();
  if (preference === "system") system.addEventListener("change", applyTheme);
  return () => system.removeEventListener("change", applyTheme);
}

export { watchTheme };
export type { Theme };
