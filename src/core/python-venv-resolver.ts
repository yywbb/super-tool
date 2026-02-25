import { stat } from "node:fs/promises";
import path from "node:path";

import { normalizeProjectPath } from "./utils.js";

export function resolveConfiguredPythonVenvPath(projectPath: string, rawVenvPath: string): string {
  const trimmed = rawVenvPath.trim();
  if (!trimmed) {
    throw new Error("python venv path is empty");
  }

  if (path.isAbsolute(trimmed)) {
    return normalizeProjectPath(trimmed);
  }

  return normalizeProjectPath(path.join(projectPath, trimmed));
}

export async function resolvePythonInterpreterFromConfiguredVenv(
  projectPath: string,
  rawVenvPath: string
): Promise<string | undefined> {
  const resolved = resolveConfiguredPythonVenvPath(projectPath, rawVenvPath);
  const candidates = process.platform === "win32"
    ? [
      resolved,
      path.join(resolved, "Scripts", "python.exe"),
      path.join(resolved, "python.exe")
    ]
    : [
      resolved,
      path.join(resolved, "bin", "python"),
      path.join(resolved, "python")
    ];

  const deduped = [...new Set(candidates.map((item) => normalizeProjectPath(item)))];
  for (const candidate of deduped) {
    // eslint-disable-next-line no-await-in-loop
    if (await isRegularFile(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}
