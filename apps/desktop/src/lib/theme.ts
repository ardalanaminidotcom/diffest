type Theme = "system" | "light" | "dark";

const themeKey = "diffest.theme";

function readTheme(): Theme {
  try {
    const saved = globalThis.localStorage.getItem(themeKey);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system";
  }
}

function saveTheme(theme: Theme): void {
  globalThis.localStorage.setItem(themeKey, theme);
}

export { type Theme, readTheme, saveTheme };
