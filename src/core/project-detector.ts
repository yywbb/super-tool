import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

import { detectPackageManager, fileExists, normalizeProjectPath, projectIdFromPath } from "./utils.js";
import { ProjectInfo } from "./types.js";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  ".idea",
  ".vscode"
]);

interface PackageJsonLike {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export class ProjectDetector {
  async detectProject(projectPath: string): Promise<ProjectInfo | null> {
    const absolutePath = normalizeProjectPath(projectPath);
    const name = path.basename(absolutePath);

    if (await this.isJavaProject(absolutePath)) {
      return {
        id: projectIdFromPath(absolutePath),
        name,
        path: absolutePath,
        type: "java"
      };
    }

    const pkgFile = path.join(absolutePath, "package.json");
    if (!(await fileExists(pkgFile))) {
      return null;
    }

    const pkg = await this.readPackageJson(pkgFile);
    const dependencies = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.devDependencies ?? {})
    };

    const isVue = Boolean(dependencies.vue || dependencies["@vue/cli-service"]);
    const isReact = Boolean(dependencies.react || dependencies["react-dom"]);
    if (!isVue && !isReact) {
      return null;
    }

    return {
      id: projectIdFromPath(absolutePath),
      name: pkg.name ?? name,
      path: absolutePath,
      type: isVue ? "vue" : "react",
      packageManager: await detectPackageManager(absolutePath),
      script: this.detectStartScript(pkg.scripts ?? {})
    };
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
        return entry.isDirectory() && !IGNORED_DIRS.has(entry.name);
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

  private async isJavaProject(projectPath: string): Promise<boolean> {
    const markers = [
      "pom.xml",
      "build.gradle",
      "build.gradle.kts",
      "mvnw",
      "mvnw.cmd",
      "gradlew",
      "gradlew.bat"
    ];

    const checks = markers.map(async (marker) => fileExists(path.join(projectPath, marker)));
    const result = await Promise.all(checks);
    return result.some(Boolean);
  }

  private async readPackageJson(filePath: string): Promise<PackageJsonLike> {
    try {
      const content = await readFile(filePath, "utf8");
      return JSON.parse(content) as PackageJsonLike;
    } catch {
      return {};
    }
  }

  private detectStartScript(scripts: Record<string, string>): string | undefined {
    if (scripts.dev) {
      return "dev";
    }
    if (scripts.start) {
      return "start";
    }
    return undefined;
  }
}

