import os from "node:os";
import * as windowsControl from "./windowsControl.js";
import * as macControl from "./macControl.js";
import * as linuxControl from "./linuxControl.js";

/**
 * Picks the platform-specific Time Doctor automation at runtime.
 *  - Windows: proven through extensive live testing (TIMEDOCTOR_UIA_FINDINGS.md).
 *  - macOS:   calibrated and tested on one real Mac.
 *  - Linux:   UNVERIFIED - X11/xdotool scripts that refuse to click until calibrated on a real
 *             Linux desktop (scripts/linux/td-calibration.sh, ONBOARDING.md).
 *  - Anything else: no automation, but everything that doesn't touch the Time Doctor app
 *    (ClickUp, the work-session log, the work update) keeps working.
 * An unsupported OS must NOT throw at import time - that would stop the whole MCP server from
 * starting, taking ClickUp-only features down with it.
 */
function unsupportedControl(platform: string) {
  const fail = async () => ({
    success: false as const,
    error: `Time Doctor automation isn't implemented for '${platform}' (Windows, macOS and Linux only). ClickUp features still work.`,
  });
  return { startTimeDoctorTracking: fail, stopTimeDoctorTracking: fail };
}

export function selectImplementation(platform: NodeJS.Platform) {
  if (platform === "win32") return windowsControl;
  if (platform === "darwin") return macControl;
  if (platform === "linux") return linuxControl;
  return unsupportedControl(platform);
}

const impl = selectImplementation(os.platform());

export const startTimeDoctorTracking = impl.startTimeDoctorTracking;
export const stopTimeDoctorTracking = impl.stopTimeDoctorTracking;
