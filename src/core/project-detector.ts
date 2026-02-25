import { readdir } from "node:fs/promises";
import path from "node:path";

import { JavaRecognizer } from "./recognizers/java-recognizer.js";
import { NodeRecognizer } from "./recognizers/node-recognizer.js";
import { PythonRecognizer } from "./recognizers/python-recognizer.js";
import { normalizeProjectPath } from "./utils.js";
import { ProjectInfo } from "./types.js";
import { ProjectRecognizer } from "./recognizers/base.js";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  "site-packages",
  "dist",
  "build",
  "target",
  ".idea",
  ".vscode"
]);
const HARD_IGNORED_SEGMENTS = new Set(["node_modules"]);

export class ProjectDetector {
  private readonly recognizers: ProjectRecognizer[];

  constructor(recognizers: ProjectRecognizer[] = [new JavaRecognizer(), new NodeRecognizer(), new PythonRecognizer()]) {
    this.recognizers = recognizers;
  }

  register(recognizer: ProjectRecognizer): void {
    const exists = this.recognizers.some((item) => item.id === recognizer.id);
    if (exists) {
      return;
    }
    this.recognizers.push(recognizer);
  }

  async detectProject(projectPath: string): Promise<ProjectInfo | null> {
    const absolutePath = normalizeProjectPath(projectPath);
    if (containsPathSegment(absolutePath, HARD_IGNORED_SEGMENTS)) {
      return null;
    }

    for (const recognizer of this.recognizers) {
      // eslint-disable-next-line no-await-in-loop
      const detected = await recognizer.detect(absolutePath);
      if (detected) {
        return detected;
      }
    }
    return null;
  }

  async scanProjects(rootPath: string, maxDepth = 3): Promise<ProjectInfo[]> {
    const absoluteRoot = normalizeProjectPath(rootPath);
    const projects = new Map<string, ProjectInfo>();

    const walk = async (currentPath: string, depth: number): Promise<void> => {
      if (depth > maxDepth) {
        return;
      }

      const currentProject = await this.detectProject(currentPath);
      if (currentProject) {
        projects.set(currentProject.id, currentProject);
      }

      let entries;
      try {
        entries = await readdir(currentPath, { withFileTypes: true });
      } catch {
        return;
      }

      const dirs = entries.filter((entry) => {
        return entry.isDirectory() && !IGNORED_DIRS.has(entry.name.toLowerCase());
      });

      await Promise.all(
        dirs.map(async (dir) => {
          await walk(path.join(currentPath, dir.name), depth + 1);
        })
      );
    };

    await walk(absoluteRoot, 0);
    return Array.from(projects.values()).sort((a, b) => a.name.localeCompare(b.name));
  }
}

function containsPathSegment(targetPath: string, segments: Set<string>): boolean {
  const normalized = normalizeProjectPath(targetPath);
  const parts = normalized
    .split(path.sep)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

  return parts.some((part) => segments.has(part));
}
