import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { ProjectInfo } from "./types.js";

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

export async function runPreflightChecks(project: ProjectInfo): Promise<PreflightResult> {
  const missing: string[] = [];

  if (project.type === "java") {
    const hasMaven = await commandExists("mvn");
    const hasGradle = await commandExists("gradle");
    const hasJava = await commandExists("java");

    if (!hasJava) {
      missing.push("java");
    }
    if (!hasMaven && !hasGradle) {
      missing.push("mvn or gradle");
    }
  }

  if (project.type === "vue" || project.type === "react") {
    if (!(await commandExists("node"))) {
      missing.push("node");
    }

    const manager = project.packageManager ?? "npm";
    if (!(await commandExists(manager))) {
      missing.push(manager);
    }
  }

  return {
    ok: missing.length === 0,
    missing
  };
}

