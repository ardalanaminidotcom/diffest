/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface AppUpdate {
  phase: "unavailable" | "idle" | "checking" | "current" | "available"
    | "downloading" | "ready" | "installing" | "restart" | "retry";
  version: string | undefined;
  percent: number | null;
  error: string;
}

interface UpdateStatus {
  action: string;
  message: string;
  footerAction?: string;
  working?: boolean;
}
/* eslint-enable @stylistic/key-spacing */

function updateStatus({ phase, version, percent, error }: AppUpdate): UpdateStatus {
  const check = "Check for Updates";
  switch (phase) {
    case "unavailable": return {
      action : check,
      message: import.meta.env.DEV
        ? "Updates are unavailable in development builds."
        : "Updates are unavailable in this build.",
    };
    case "checking": return {
      action : "Checking…",
      message: "Contacting the update server…",
      working: true,
    };
    case "current": return {
      action : check,
      message: "Diffest is up to date.",
    };
    case "available": return {
      action      : `Download ${ version }`,
      footerAction: `Download Diffest ${ version }`,
      message     : error || `Version ${ version } is available.`,
    };
    case "downloading": return {
      action      : percent === null ? "Downloading…" : `Downloading ${ percent }%`,
      footerAction: percent === null ? "Downloading update" : `Downloading update (${ percent }%)`,
      message     : `Downloading Diffest ${ version }`,
      working     : true,
    };
    case "ready": return {
      action      : "Install and Restart",
      footerAction: "Install and Restart",
      message     : `Version ${ version } is ready to install.`,
    };
    case "installing": return {
      action      : "Installing…",
      footerAction: "Installing update",
      message     : `Installing Diffest ${ version }`,
      working     : true,
    };
    case "restart": return {
      action      : error ? "Restart Diffest" : "Restarting…",
      footerAction: error ? "Restart Diffest" : "Restarting Diffest…",
      message     : error || "Restarting Diffest…",
      working     : !error,
    };
    case "retry": return {
      action      : "Try Again",
      footerAction: "Check for Updates Again",
      message     : error,
    };
    default: return {
      action : error ? "Try Again" : check,
      message: error || "Check for a newer version of Diffest.",
    };
  }
}

export { type AppUpdate, type UpdateStatus, updateStatus };
