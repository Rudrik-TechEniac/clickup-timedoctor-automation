import { spawn } from "node:child_process";
import path from "node:path";
import { config } from "../config.js";

/**
 * Linux equivalent of windowsControl.ts / macControl.ts: runs bash scripts that drive the Time
 * Doctor desktop app with xdotool. X11 (Xorg) sessions only - which is also what Time Doctor's own
 * Linux app requires. UNVERIFIED on real hardware: written in a Windows-only session, so the
 * scripts refuse to click until someone has measured real coordinates on an actual Linux desktop
 * (see scripts/linux/td-calibration.sh and ../../ONBOARDING.md).
 */

interface ScriptResult {
  success: boolean;
  error?: string;
  [key: string]: unknown;
}

function runBashScript(scriptName: string, args: string[]): Promise<ScriptResult> {
  return new Promise((resolve) => {
    const scriptPath = path.join(config.tdScriptsDir, scriptName);
    // Arguments go as argv, never through a shell string, so ticket titles containing quotes,
    // ampersands or $ are passed through untouched.
    const proc = spawn("bash", [scriptPath, ...args]);

    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));

    proc.on("close", (code) => {
      const resultLine = stdout
        .split(/\r?\n/)
        .find((line) => line.startsWith("RESULT_JSON: "));

      if (resultLine) {
        try {
          resolve(JSON.parse(resultLine.slice("RESULT_JSON: ".length)));
          return;
        } catch {
          // fall through to generic handling below
        }
      }

      resolve(
        code === 0
          ? { success: true, stdout }
          : { success: false, error: stderr.trim() || `Script exited with code ${code}`, stdout }
      );
    });

    // e.g. bash isn't installed: report it as a failed action instead of throwing.
    proc.on("error", (err) => resolve({ success: false, error: `Could not run bash: ${err.message}` }));
  });
}

export async function startTimeDoctorTracking(
  taskTitle: string,
  ticketLink: string,
  projectName?: string
): Promise<ScriptResult> {
  if (config.tdAutomationDisabled) {
    return { success: true, skipped: true, reason: "TD_AUTOMATION_DISABLED=true" };
  }
  const args = [taskTitle, ticketLink];
  if (projectName) args.push(projectName);
  return runBashScript("td-add-and-start-task.sh", args);
}

export async function stopTimeDoctorTracking(): Promise<ScriptResult> {
  if (config.tdAutomationDisabled) {
    return { success: true, skipped: true, reason: "TD_AUTOMATION_DISABLED=true" };
  }
  return runBashScript("td-stop-current-task.sh", []);
}
