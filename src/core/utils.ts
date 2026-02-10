import { createHash } from "node:crypto";
import { access } from "node:fs/promises";
import path from "node:path";

import { PackageManager } from "./types.js";

export function normalizeProjectPath(inputPath: string): string {
  return path.resolve(inputPath);
}

export function projectIdFromPath(absolutePath: string): string {
  const short = createHash("sha1").update(absolutePath).digest("hex").slice(0, 10);
  return `proj-${short}`;
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function detectPackageManager(projectPath: string): Promise<PackageManager> {
  if (await fileExists(path.join(projectPath, "pnpm-lock.yaml"))) {
    return "pnpm";
  }

  if (await fileExists(path.join(projectPath, "yarn.lock"))) {
    return "yarn";
  }

  return "npm";
}

