import path from "node:path";
import { readFile } from "node:fs/promises";

import { ProjectAdapter } from "./base.js";
import { detectNodePortFromConfig } from "../port-config-scanner.js";
import { checkRequiredCommands, PreflightResult } from "../preflight.js";
import { ProjectInfo, StartSpec } from "../types.js";
import { detectPackageManager } from "../utils.js";

interface PackageJsonLike {
  scripts?: Record<string, string>;
}

export class NodeAdapter implements ProjectAdapter {
  readonly id = "node";

  supports(project: ProjectInfo): boolean {
    return project.type === "vue" || project.type === "react";
  }

  getHealthPaths(): string[] {
    return ["/"];
  }

  async checkPreflight(project: ProjectInfo): Promise<PreflightResult> {
    const manager = project.packageManager ?? await detectPackageManager(project.path);
    return checkRequiredCommands(["node", manager]);
  }

  async buildStartSpec(project: ProjectInfo): Promise<StartSpec> {
    const pkgJsonPath = path.join(project.path, "package.json");
    const pkg = await this.readPackageJson(pkgJsonPath);
    const scripts = pkg.scripts ?? {};
    const script = project.script ?? (scripts.dev ? "dev" : scripts.start ? "start" : undefined);

    if (!script) {
      throw new Error(`No dev/start script found in ${pkgJsonPath}`);
    }

    const manager = project.packageManager ?? await detectPackageManager(project.path);
    const { command, args } = this.buildCommand(manager, script);
    const scriptCommand = scripts[script] ?? "";
    const projectType = project.type === "vue" ? "vue" : "react";
    const detectedPort = await detectNodePortFromConfig(project.path, {
      projectType,
      scriptCommand
    });

    return {
      command,
      args,
      cwd: project.path,
      commandPreview: `${command} ${args.join(" ")}`,
      portConfig: this.buildPortConfig(projectType, manager, scriptCommand, detectedPort),
      healthPaths: this.getHealthPaths()
    };
  }

  private buildCommand(manager: "npm" | "pnpm" | "yarn", script: string): { command: string; args: string[] } {
    if (manager === "yarn") {
      return {
        command: "yarn",
        args: [script]
      };
    }

    return {
      command: manager,
      args: ["run", script]
    };
  }

  private buildPortConfig(
    type: "vue" | "react",
    manager: "npm" | "pnpm" | "yarn",
    scriptCommand: string,
    detectedPort: { port?: number; host?: string; source?: string }
  ): StartSpec["portConfig"] {
    const preferredPort = detectedPort.port ?? (type === "vue" ? 5173 : 3000);
    const normalized = scriptCommand.toLowerCase();
    const scriptAlreadyHasPort = detectedPort.source === "package.json scripts";

    let argTemplate: string[] | undefined;
    if (!scriptAlreadyHasPort && (normalized.includes("vite") || normalized.includes("vue-cli-service serve"))) {
      argTemplate = manager === "yarn"
        ? ["--port", "{port}"]
        : ["--", "--port", "{port}"];
    } else if (!scriptAlreadyHasPort && normalized.includes("next dev")) {
      argTemplate = manager === "yarn"
        ? ["-p", "{port}"]
        : ["--", "-p", "{port}"];
    }

    return {
      preferredPort,
      preferredHost: detectedPort.host,
      envKeys: ["PORT"],
      argTemplate
    };
  }

  private async readPackageJson(filePath: string): Promise<PackageJsonLike> {
    const content = await readFile(filePath, "utf8");
    return JSON.parse(content) as PackageJsonLike;
  }
}
