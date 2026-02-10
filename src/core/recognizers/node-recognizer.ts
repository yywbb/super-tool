import { readFile } from "node:fs/promises";
import path from "node:path";

import { detectPackageManager, fileExists, projectIdFromPath } from "../utils.js";
import { ProjectInfo } from "../types.js";
import { ProjectRecognizer } from "./base.js";

interface PackageJsonLike {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export class NodeRecognizer implements ProjectRecognizer {
  readonly id = "node";

  async detect(projectPath: string): Promise<ProjectInfo | null> {
    const pkgFile = path.join(projectPath, "package.json");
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

    const name = path.basename(projectPath);
    return {
      id: projectIdFromPath(projectPath),
      name: pkg.name ?? name,
      path: projectPath,
      type: isVue ? "vue" : "react",
      packageManager: await detectPackageManager(projectPath),
      script: this.detectStartScript(pkg.scripts ?? {})
    };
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

