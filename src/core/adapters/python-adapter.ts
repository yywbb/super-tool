import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { ProjectAdapter } from "./base.js";
import { detectPythonPortFromConfig } from "../port-config-scanner.js";
import { commandExists, PreflightResult } from "../preflight.js";
import { resolveConfiguredPythonVenvPath, resolvePythonInterpreterFromConfiguredVenv } from "../python-venv-resolver.js";
import { ProjectInfo, StartSpec } from "../types.js";
import { fileExists } from "../utils.js";

interface PythonLauncher {
  command: string;
  prefixArgs: string[];
}

type PythonLaunchProfile =
  | { kind: "django"; file: "manage.py" }
  | { kind: "uvicorn"; module: string; appVar: string; sourceFile: string }
  | { kind: "flask"; module: string; appVar: string; sourceFile: string }
  | { kind: "script"; file: string };

const SCRIPT_ENTRY_CANDIDATES = ["main.py", "app.py", "run.py", "server.py"];
const PYTHON_PORT_ENV_KEYS = ["PORT", "SERVER_PORT", "FLASK_RUN_PORT", "UVICORN_PORT", "DJANGO_PORT"];
const PYTHON_SCAN_IGNORED_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  ".venv",
  "venv",
  "env",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  "site-packages",
  "node_modules",
  "dist",
  "build"
]);

export class PythonAdapter implements ProjectAdapter {
  readonly id = "python";

  supports(project: ProjectInfo): boolean {
    return project.type === "python";
  }

  getHealthPaths(): string[] {
    return ["/health", "/healthz", "/docs", "/"];
  }

  async checkPreflight(project: ProjectInfo): Promise<PreflightResult> {
    const missing: string[] = [];
    const configuredVenvPath = project.pythonVenvPath?.trim();
    if (configuredVenvPath) {
      const configuredInterpreter = await resolvePythonInterpreterFromConfiguredVenv(project.path, configuredVenvPath);
      if (!configuredInterpreter) {
        const normalizedVenv = resolveConfiguredPythonVenvPath(project.path, configuredVenvPath);
        missing.push(`configured python venv invalid: ${normalizedVenv}`);
      }
    }

    const launcher = await this.resolvePythonLauncher(project.path, project.pythonVenvPath);
    if (!launcher) {
      missing.push("python (or py on Windows)");
    }

    const profile = await this.detectLaunchProfile(project.path);
    if (!profile) {
      missing.push("python entrypoint (Django/FastAPI/Flask/main.py/app.py/run.py/server.py)");
    }

    return {
      ok: missing.length === 0,
      missing
    };
  }

  async buildStartSpec(project: ProjectInfo): Promise<StartSpec> {
    const launcher = await this.resolvePythonLauncher(project.path, project.pythonVenvPath);
    if (!launcher) {
      if (project.pythonVenvPath?.trim()) {
        const normalizedVenv = resolveConfiguredPythonVenvPath(project.path, project.pythonVenvPath);
        throw new Error(`Configured python venv is invalid: ${normalizedVenv}`);
      }
      throw new Error(`No python interpreter found for ${project.path}.`);
    }

    const profile = await this.detectLaunchProfile(project.path);
    if (!profile) {
      throw new Error(`No runnable python entrypoint found in ${project.path}.`);
    }

    const detectedPort = await detectPythonPortFromConfig(project.path);
    const preferredHost = detectedPort.host;
    const host = preferredHost ?? "127.0.0.1";
    const preferredPort = detectedPort.port ?? this.defaultPortByProfile(profile);

    if (profile.kind === "django") {
      const args = [...launcher.prefixArgs, profile.file, "runserver"];
      return this.buildSpec(project.path, launcher.command, args, {
        preferredPort,
        preferredHost,
        argTemplate: [`${host}:{port}`]
      });
    }

    if (profile.kind === "uvicorn") {
      const args = [...launcher.prefixArgs, "-m", "uvicorn", `${profile.module}:${profile.appVar}`];
      return this.buildSpec(project.path, launcher.command, args, {
        preferredPort,
        preferredHost,
        argTemplate: ["--host", host, "--port", "{port}"]
      });
    }

    if (profile.kind === "flask") {
      const args = [...launcher.prefixArgs, "-m", "flask", "--app", `${profile.module}:${profile.appVar}`, "run"];
      return this.buildSpec(project.path, launcher.command, args, {
        preferredPort,
        preferredHost,
        argTemplate: ["--host", host, "--port", "{port}"]
      });
    }

    const args = [...launcher.prefixArgs, profile.file];
    return this.buildSpec(project.path, launcher.command, args, {
      preferredPort,
      preferredHost
    });
  }

  private buildSpec(
    projectPath: string,
    command: string,
    args: string[],
    options: {
      preferredPort: number;
      preferredHost?: string;
      argTemplate?: string[];
    }
  ): StartSpec {
    return {
      command,
      args,
      cwd: projectPath,
      commandPreview: `${command} ${args.join(" ")}`,
      portConfig: {
        preferredPort: options.preferredPort,
        preferredHost: options.preferredHost,
        envKeys: PYTHON_PORT_ENV_KEYS,
        argTemplate: options.argTemplate
      },
      healthPaths: this.getHealthPaths()
    };
  }

  private defaultPortByProfile(profile: PythonLaunchProfile): number {
    if (profile.kind === "flask") {
      return 5000;
    }
    return 8000;
  }

  private async resolvePythonLauncher(projectPath: string, configuredVenvPath?: string): Promise<PythonLauncher | null> {
    const normalizedConfigured = configuredVenvPath?.trim();
    if (normalizedConfigured) {
      const configuredInterpreter = await resolvePythonInterpreterFromConfiguredVenv(projectPath, normalizedConfigured);
      if (!configuredInterpreter) {
        return null;
      }
      return {
        command: configuredInterpreter,
        prefixArgs: []
      };
    }

    const localCandidates = process.platform === "win32"
      ? [".venv\\Scripts\\python.exe", "venv\\Scripts\\python.exe", "env\\Scripts\\python.exe"]
      : [".venv/bin/python", "venv/bin/python", "env/bin/python"];

    for (const candidate of localCandidates) {
      const absolutePath = path.join(projectPath, candidate);
      // eslint-disable-next-line no-await-in-loop
      if (await fileExists(absolutePath)) {
        return {
          command: absolutePath,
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

  private async detectLaunchProfile(projectPath: string): Promise<PythonLaunchProfile | null> {
    const manageFile = path.join(projectPath, "manage.py");
    if (await fileExists(manageFile)) {
      return { kind: "django", file: "manage.py" };
    }

    const fastApiTarget = await this.findFrameworkTarget(projectPath, "fastapi");
    if (fastApiTarget) {
      return {
        kind: "uvicorn",
        module: fastApiTarget.module,
        appVar: fastApiTarget.appVar,
        sourceFile: fastApiTarget.relativePath
      };
    }

    const flaskTarget = await this.findFrameworkTarget(projectPath, "flask");
    if (flaskTarget) {
      return {
        kind: "flask",
        module: flaskTarget.module,
        appVar: flaskTarget.appVar,
        sourceFile: flaskTarget.relativePath
      };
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

  private async findFrameworkTarget(
    projectPath: string,
    framework: "fastapi" | "flask"
  ): Promise<{ module: string; appVar: string; relativePath: string } | null> {
    const files = await listPythonSourceFiles(projectPath, 2, 160);
    for (const relativePath of files) {
      const absolutePath = path.join(projectPath, relativePath);
      const content = await readSafeUtf8(absolutePath);
      if (!content) {
        continue;
      }

      const parsed = framework === "fastapi"
        ? parseFastApiAppTarget(content)
        : parseFlaskAppTarget(content);
      if (!parsed) {
        continue;
      }

      const module = toPythonModulePath(relativePath);
      if (!module) {
        continue;
      }

      return {
        module,
        appVar: parsed.appVar,
        relativePath
      };
    }

    return null;
  }
}

async function listPythonSourceFiles(projectPath: string, maxDepth: number, maxFiles: number): Promise<string[]> {
  const queue: Array<{ currentPath: string; depth: number }> = [{ currentPath: projectPath, depth: 0 }];
  const files: string[] = [];

  while (queue.length > 0 && files.length < maxFiles) {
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

    for (const entry of entries) {
      if (files.length >= maxFiles) {
        break;
      }

      const fullPath = path.join(current.currentPath, entry.name);
      const relativePath = path.relative(projectPath, fullPath);
      const lowerName = entry.name.toLowerCase();

      if (entry.isFile() && lowerName.endsWith(".py")) {
        files.push(relativePath);
        continue;
      }

      if (entry.isDirectory() && current.depth < maxDepth && !PYTHON_SCAN_IGNORED_DIRS.has(lowerName)) {
        queue.push({
          currentPath: fullPath,
          depth: current.depth + 1
        });
      }
    }
  }

  return files.sort((left, right) => scoreFilePriority(left) - scoreFilePriority(right));
}

function scoreFilePriority(relativePath: string): number {
  const normalized = relativePath.replace(/\\/g, "/").toLowerCase();
  const base = path.posix.basename(normalized);
  if (base === "main.py") {
    return 1;
  }
  if (base === "app.py") {
    return 2;
  }
  if (base === "server.py") {
    return 3;
  }
  if (base === "run.py") {
    return 4;
  }
  return 10 + normalized.split("/").length;
}

function parseFastApiAppTarget(content: string): { appVar: string } | null {
  if (!/\bFastAPI\s*\(/.test(content)) {
    return null;
  }

  const assignment = content.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*FastAPI\s*\(/m);
  if (assignment) {
    return {
      appVar: assignment[1]
    };
  }

  return {
    appVar: "app"
  };
}

function parseFlaskAppTarget(content: string): { appVar: string } | null {
  if (!/\bFlask\s*\(/.test(content)) {
    return null;
  }

  const assignment = content.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*Flask\s*\(/m);
  if (assignment) {
    return {
      appVar: assignment[1]
    };
  }

  return {
    appVar: "app"
  };
}

function toPythonModulePath(relativePath: string): string | null {
  const normalized = relativePath.replace(/\\/g, "/");
  if (!normalized.endsWith(".py")) {
    return null;
  }

  const withoutExt = normalized.slice(0, -3);
  const parts = withoutExt.split("/").filter(Boolean);
  if (parts.length === 0) {
    return null;
  }

  if (parts[parts.length - 1] === "__init__") {
    parts.pop();
  }
  if (parts.length === 0) {
    return null;
  }

  return parts.join(".");
}

async function readSafeUtf8(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function hasPythonMainGuard(filePath: string): Promise<boolean> {
  const content = await readSafeUtf8(filePath);
  if (!content) {
    return false;
  }
  return /if\s+__name__\s*==\s*['"]__main__['"]\s*:/.test(content);
}
