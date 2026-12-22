type Chrome = "macos" | "windows" | "gnome" | "linux";

export function windowChrome(): Chrome | undefined {
  return (globalThis as typeof globalThis & { diffestWindowChrome?: Chrome; }).diffestWindowChrome;
}
