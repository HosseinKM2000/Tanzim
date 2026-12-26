export const ANDROID_SHELL_PACKAGE = "ir.tanzimapp.android";

type ShellBridge = {
  getVersionCode?: () => number;
};

export function shellVersionFromUserAgent(userAgent: string): number | null {
  const match = /TanzimAndroid\/(\d+)/.exec(userAgent);
  if (!match) return null;
  const code = Number(match[1]);
  return Number.isFinite(code) && code > 0 ? code : null;
}

export function readEmbeddedShellVersion(): number | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as Window & { TanzimShell?: ShellBridge }).TanzimShell;
  if (typeof bridge?.getVersionCode === "function") {
    const code = Number(bridge.getVersionCode());
    if (Number.isFinite(code) && code > 0) return code;
  }
  return shellVersionFromUserAgent(navigator.userAgent);
}

export function shouldOfferAndroidUpdate(input: {
  packageName: string;
  inAndroidShell: boolean;
  shellVersion: number | null;
  remoteVersion: number;
}): boolean {
  const insideShell = input.inAndroidShell || input.packageName === ANDROID_SHELL_PACKAGE || input.shellVersion != null;
  if (!insideShell || input.remoteVersion <= 0) return false;
  // Builds through 2.4.0 do not expose a version. Treat that silence as older than the published APK.
  const installed = input.shellVersion ?? 0;
  return input.remoteVersion > installed;
}
