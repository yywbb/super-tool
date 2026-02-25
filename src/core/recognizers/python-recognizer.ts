import { readdir } from "node:fs/promises";
import path from "node:path";

import { fileExists, projectIdFromPath } from "../utils.js";
import { ProjectInfo } from "../types.js";
import { ProjectRecognizer } from "./base.js";

const PYTHON_STRONG_MARKERS = [
  "pyproject.toml",
  "setup.py",
  "setup.cfg",
  "Pipfile"
];

const PYTHON_WEAK_MARKERS = [
  "requirements.txt",
  "requirements-dev.txt",
  "requirements-prod.txt",
  "poetry.lock"
];

const SOURCE_SCAN_IGNORED_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "__pycache__",
  ".venv",
  "venv",
  "env",
  ".mypy_cache",
  ".pytest_cache",
  "node_modules",
  "site-packages",
  "dist",
  "build"
]);

export class PythonRecognizer implements ProjectRecognizer {
  readonly id = "python";

  async detect(projectPath: string): Promise<ProjectInfo | null> {
    const strongChecks = PYTHON_STRONG_MARKERS.map(async (marker) => fileExists(path.join(projectPath, marker)));
    const strongResult = await Promise.all(strongChecks);
    if (strongResult.some(Boolean)) {
      return this.buildProject(projectPath);
    }

    const weakChecks = PYTHON_WEAK_MARKERS.map(async (marker) => fileExists(path.join(projectPath, marker)));
    const weakResult = await Promise.all(weakChecks);
    if (!weakResult.some(Boolean)) {
      return null;
    }

    const hasSource = await hasPythonSourceHint(projectPath, 2);
    if (!hasSource) {
      return null;
    }

    return this.buildProject(projectPath);
  }

  private buildProject(projectPath: string): ProjectInfo {
    return {
      id: projectIdFromPath(projectPath),
      name: path.basename(projectPath),
      path: projectPath,
      type: "python"
    };
  }
}

async function hasPythonSourceHint(projectPath: string, maxDepth: number): Promise<boolean> {
  const queue: Array<{ currentPath: string; depth: number }> = [{ currentPath: projectPath, depth: 0 }];
  let scannedDirCount = 0;
  const MAX_SCANNED_DIRS = 100;

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) {
      break;
    }

    let entries;
    try {
      entries = await readdir(current.currentPath, { withFileTypes: true });
    } catch {
      continue;
    }

    scannedDirCount += 1;
    if (scannedDirCount > MAX_SCANNED_DIRS) {
      return false;
    }

    for (const entry of entries) {
      const lowerName = entry.name.toLowerCase();
      if (entry.isFile() && lowerName.endsWith(".py")) {
        return true;
      }
    }

    if (current.depth >= maxDepth) {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      const lowerName = entry.name.toLowerCase();
      if (SOURCE_SCAN_IGNORED_DIRS.has(lowerName)) {
        continue;
      }

      queue.push({
        currentPath: path.join(current.currentPath, entry.name),
        depth: current.depth + 1
      });
    }
  }

  return false;
}
