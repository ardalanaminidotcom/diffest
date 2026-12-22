type Chrome = "macos" | "windows" | "gnome" | "linux";

export function windowChrome(): Chrome | undefined {
  return (globalThis as typeof globalThis & { diffestWindowChrome?: Chrome; }).diffestWindowChrome;
}

export function usesWebKit(): boolean {
  const chrome = windowChrome();
  return chrome === "macos" || chrome === "gnome" || chrome === "linux";
}
