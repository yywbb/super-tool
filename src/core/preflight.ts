import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface PreflightResult {
  ok: boolean;
  missing: string[];
}

export async function commandExists(command: string): Promise<boolean> {
  const probe = process.platform === "win32" ? "where" : "which";
  try {
    await execFileAsync(probe, [command]);
    return true;
  } catch {
    return false;
  }
}

export async function checkRequiredCommands(commands: string[]): Promise<PreflightResult> {
  const missing: string[] = [];
  for (const command of commands) {
    // eslint-disable-next-line no-await-in-loop
    if (!(await commandExists(command))) {
      missing.push(command);
    }
  }

  return {
    ok: missing.length === 0,
    missing
  };
}

