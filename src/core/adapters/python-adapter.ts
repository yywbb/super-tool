import path from "node:path";
import { readFile } from "node:fs/promises";

import { ProjectAdapter } from "./base.js";
import { detectPythonPortFromConfig } from "../port-config-scanner.js";
import { commandExists, PreflightResult } from "../preflight.js";
import { ProjectInfo, StartSpec } from "../types.js";
import { fileExists } from "../utils.js";

interface PythonLauncher {
  command: string;
  prefixArgs: string[];
}

type PythonEntrypoint =
  | { kind: "django"; file: "manage.py" }
  | { kind: "script"; file: string };

const SCRIPT_ENTRY_CANDIDATES = ["main.py", "app.py", "run.py", "server.py"];
const PYTHON_PORT_ENV_KEYS = ["PORT", "SERVER_PORT", "FLASK_RUN_PORT", "UVICORN_PORT"];

export class PythonAdapter implements ProjectAdapter {
  readonly id = "python";

  supports(project: ProjectInfo): boolean {
    return project.type === "python";
  }

  getHealthPaths(): string[] {
    return ["/health", "/healthz", "/"];
  }

  async checkPreflight(project: ProjectInfo): Promise<PreflightResult> {
    const missing: string[] = [];
    const launcher = await this.resolvePythonLauncher(project.path);
    if (!launcher) {
      missing.push("python (or py on Windows)");
    }

    const entry = await this.detectEntrypoint(project.path);
    if (!entry) {
      missing.push("python entrypoint (manage.py/main.py/app.py/run.py/server.py)");
    }

    return {
      ok: missing.length === 0,
      missing
    };
  }

  async buildStartSpec(project: ProjectInfo): Promise<StartSpec> {
    const launcher = await this.resolvePythonLauncher(project.path);
    if (!launcher) {
      throw new Error(`No python interpreter found for ${project.path}.`);
    }

    const entry = await this.detectEntrypoint(project.path);
    if (!entry) {
      throw new Error(`No runnable python entrypoint found in ${project.path}.`);
    }

    const detectedPort = await detectPythonPortFromConfig(project.path);
    const preferredPort = detectedPort.port ?? 8000;
    const preferredHost = detectedPort.host;

    if (entry.kind === "django") {
      const host = preferredHost ?? "127.0.0.1";
      const args = [...launcher.prefixArgs, entry.file, "runserver"];
      return {
        command: launcher.command,
        args,
        cwd: project.path,
        commandPreview: `${launcher.command} ${args.join(" ")}`,
        portConfig: {
          preferredPort,
          preferredHost,
          envKeys: PYTHON_PORT_ENV_KEYS,
          argTemplate: [`${host}:{port}`]
        },
        healthPaths: this.getHealthPaths()
      };
    }

    const args = [...launcher.prefixArgs, entry.file];
    return {
      command: launcher.command,
      args,
      cwd: project.path,
      commandPreview: `${launcher.command} ${args.join(" ")}`,
      portConfig: {
        preferredPort,
        preferredHost,
        envKeys: PYTHON_PORT_ENV_KEYS
      },
      healthPaths: this.getHealthPaths()
    };
  }

  private async resolvePythonLauncher(projectPath: string): Promise<PythonLauncher | null> {
    const localCandidates = process.platform === "win32"
      ? [".venv\\Scripts\\python.exe", "venv\\Scripts\\python.exe", "env\\Scripts\\python.exe"]
      : [".venv/bin/python", "venv/bin/python", "env/bin/python"];

    for (const candidate of localCandidates) {
      // eslint-disable-next-line no-await-in-loop
      if (await fileExists(path.join(projectPath, candidate))) {
        return {
          command: candidate,
          prefixArgs: []
        };
      }
    }

    if (await commandExists("python")) {
      return {
        command: "python",
        prefixArgs: []
      };
    }

    if (process.platform === "win32" && await commandExists("py")) {
      return {
        command: "py",
        prefixArgs: ["-3"]
      };
    }

    return null;
  }

  private async detectEntrypoint(projectPath: string): Promise<PythonEntrypoint | null> {
    const manageFile = path.join(projectPath, "manage.py");
    if (await fileExists(manageFile)) {
      return { kind: "django", file: "manage.py" };
    }

    for (const filename of SCRIPT_ENTRY_CANDIDATES) {
      const absolutePath = path.join(projectPath, filename);
      // eslint-disable-next-line no-await-in-loop
      if (!(await fileExists(absolutePath))) {
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      if (await hasPythonMainGuard(absolutePath)) {
        return { kind: "script", file: filename };
      }
    }

    for (const filename of SCRIPT_ENTRY_CANDIDATES) {
      const absolutePath = path.join(projectPath, filename);
      // eslint-disable-next-line no-await-in-loop
      if (await fileExists(absolutePath)) {
        return { kind: "script", file: filename };
      }
    }

    return null;
  }
}

async function hasPythonMainGuard(filePath: string): Promise<boolean> {
  try {
    const content = await readFile(filePath, "utf8");
    return /if\s+__name__\s*==\s*['"]__main__['"]\s*:/.test(content);
  } catch {
    return false;
  }
}
