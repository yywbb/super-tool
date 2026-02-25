#!/usr/bin/env node
import { Command } from "commander";

import { startLocalApiServer } from "../server/local-api-server.js";

const program = new Command();

program
  .name("super-tool")
  .description("Start and manage Java, Vue, React, Python projects with CLI + GUI")
  .version("0.1.0")
  .option("--api <url>", "Local API endpoint", process.env.SUPER_TOOL_API ?? "http://127.0.0.1:7777");

program
  .command("serve")
  .description("Start local API server and GUI")
  .option("--host <host>", "Host to bind", "127.0.0.1")
  .option("--port <port>", "Port to bind", "7777")
  .action(async (options: { host: string; port: string }) => {
    const port = Number.parseInt(options.port, 10);
    if (Number.isNaN(port)) {
      throw new Error(`Invalid port: ${options.port}`);
    }

    const server = await startLocalApiServer(options.host, port);
    process.stdout.write(`Super Tool running at http://${options.host}:${port}\n`);
    process.stdout.write(`GUI: http://${options.host}:${port}\n`);

    const shutdown = async () => {
      await server.close();
      process.exit(0);
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

program
  .command("scan")
  .description("Scan workspace for Java/Vue/React/Python projects")
  .argument("<path>", "Workspace path")
  .option("--depth <depth>", "Recursive scan depth", "3")
  .action(async (workspacePath: string, options: { depth: string }, command: Command) => {
    const api = getApiUrl(command);
    const depth = Number.parseInt(options.depth, 10);
    const query = new URLSearchParams({
      path: workspacePath,
      depth: Number.isNaN(depth) ? "3" : String(depth)
    });

    const result = await apiRequest(`${api}/api/projects/scan?${query.toString()}`, {
      method: "GET"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("scan-history")
  .description("List persisted scan history records")
  .option("--limit <limit>", "Max records", "20")
  .action(async (options: { limit: string }, command: Command) => {
    const api = getApiUrl(command);
    const limit = Number.parseInt(options.limit, 10);
    const safeLimit = Number.isNaN(limit) ? 20 : Math.max(1, Math.min(500, limit));
    const result = await apiRequest(`${api}/api/scans/history?limit=${safeLimit}`, {
      method: "GET"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("scan-history-delete")
  .description("Delete one scan history record by id")
  .argument("<id>", "History id")
  .action(async (historyId: string, _options: unknown, command: Command) => {
    const api = getApiUrl(command);
    const id = Number.parseInt(historyId, 10);
    if (Number.isNaN(id)) {
      throw new Error(`Invalid history id: ${historyId}`);
    }
    const result = await apiRequest(`${api}/api/scans/history/${id}`, {
      method: "DELETE"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("scan-history-clear")
  .description("Clear scan history, optionally by workspace path")
  .option("--path <path>", "Only clear records for one workspace path")
  .action(async (options: { path?: string }, command: Command) => {
    const api = getApiUrl(command);
    const query = options.path ? `?path=${encodeURIComponent(options.path)}` : "";
    const result = await apiRequest(`${api}/api/scans/history${query}`, {
      method: "DELETE"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("commands-list")
  .description("List maintained common commands")
  .option("--project <projectId>", "Filter by project id")
  .action(async (options: { project?: string }, command: Command) => {
    const api = getApiUrl(command);
    const query = options.project ? `?projectId=${encodeURIComponent(options.project)}` : "";
    const result = await apiRequest(`${api}/api/commands${query}`, {
      method: "GET"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("commands-add")
  .description("Add a maintained common command")
  .requiredOption("--name <name>", "Command display name")
  .requiredOption("--cmd <commandLine>", "Command line content")
  .option("--project <projectId>", "Bind to a project id")
  .option("--desc <description>", "Description")
  .action(async (options: { name: string; cmd: string; project?: string; desc?: string }, command: Command) => {
    const api = getApiUrl(command);
    const result = await apiRequest(`${api}/api/commands`, {
      method: "POST",
      body: JSON.stringify({
        name: options.name,
        commandLine: options.cmd,
        projectId: options.project,
        description: options.desc
      })
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("commands-update")
  .description("Update one maintained common command")
  .argument("<id>", "Command id")
  .option("--name <name>", "New name")
  .option("--cmd <commandLine>", "New command line")
  .option("--project <projectId>", "Rebind to project id")
  .option("--global", "Set as global command (clear project binding)")
  .option("--desc <description>", "Description")
  .action(async (
    idRaw: string,
    options: { name?: string; cmd?: string; project?: string; global?: boolean; desc?: string },
    command: Command
  ) => {
    const id = Number.parseInt(idRaw, 10);
    if (Number.isNaN(id)) {
      throw new Error(`Invalid command id: ${idRaw}`);
    }

    const api = getApiUrl(command);
    const payload: Record<string, unknown> = {};
    if (options.name !== undefined) {
      payload.name = options.name;
    }
    if (options.cmd !== undefined) {
      payload.commandLine = options.cmd;
    }
    if (options.project !== undefined) {
      payload.projectId = options.project;
    }
    if (options.global) {
      payload.projectId = null;
    }
    if (options.desc !== undefined) {
      payload.description = options.desc;
    }

    const result = await apiRequest(`${api}/api/commands/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("commands-use")
  .description("Mark command as used (increase use count)")
  .argument("<id>", "Command id")
  .action(async (idRaw: string, _options: unknown, command: Command) => {
    const id = Number.parseInt(idRaw, 10);
    if (Number.isNaN(id)) {
      throw new Error(`Invalid command id: ${idRaw}`);
    }
    const api = getApiUrl(command);
    const result = await apiRequest(`${api}/api/commands/${id}/use`, {
      method: "POST"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("commands-delete")
  .description("Delete one maintained common command")
  .argument("<id>", "Command id")
  .action(async (idRaw: string, _options: unknown, command: Command) => {
    const id = Number.parseInt(idRaw, 10);
    if (Number.isNaN(id)) {
      throw new Error(`Invalid command id: ${idRaw}`);
    }
    const api = getApiUrl(command);
    const result = await apiRequest(`${api}/api/commands/${id}`, {
      method: "DELETE"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("register")
  .description("Register a project by exact path without scanning")
  .argument("<path>", "Project path")
  .action(async (projectPath: string, _options: unknown, command: Command) => {
    const api = getApiUrl(command);
    const result = await apiRequest(`${api}/api/projects/register`, {
      method: "POST",
      body: JSON.stringify({ path: projectPath })
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("unregister")
  .description("Remove a project from managed list by id (does not delete files)")
  .argument("<id>", "Project id")
  .action(async (projectId: string, _options: unknown, command: Command) => {
    const api = getApiUrl(command);
    const result = await apiRequest(`${api}/api/projects/${projectId}`, {
      method: "DELETE"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("python-venv")
  .description("Set or clear python virtual environment path for a managed python project")
  .argument("<id>", "Project id")
  .option("--path <venvPath>", "Virtual environment path or python executable path")
  .option("--clear", "Clear configured python virtual environment path")
  .action(
    async (projectId: string, options: { path?: string; clear?: boolean }, command: Command) => {
      if (!options.clear && options.path === undefined) {
        throw new Error("Provide --path <venvPath> or use --clear.");
      }
      if (options.clear && options.path !== undefined) {
        throw new Error("Use either --path or --clear, not both.");
      }

      const api = getApiUrl(command);
      const result = await apiRequest(`${api}/api/projects/${projectId}/python-env`, {
        method: "POST",
        body: JSON.stringify({
          venvPath: options.clear ? null : options.path
        })
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    }
  );

program
  .command("start")
  .description("Start a project by path")
  .argument("<path>", "Project path")
  .action(async (projectPath: string, _options: unknown, command: Command) => {
    const api = getApiUrl(command);
    const result = await apiRequest(`${api}/api/projects/start`, {
      method: "POST",
      body: JSON.stringify({ path: projectPath })
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("stop")
  .description("Stop a running project by id")
  .argument("<id>", "Project id")
  .action(async (projectId: string, _options: unknown, command: Command) => {
    const api = getApiUrl(command);
    const result = await apiRequest(`${api}/api/projects/${projectId}/stop`, {
      method: "POST"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("restart")
  .description("Restart a project by id")
  .argument("<id>", "Project id")
  .action(async (projectId: string, _options: unknown, command: Command) => {
    const api = getApiUrl(command);
    const result = await apiRequest(`${api}/api/projects/${projectId}/restart`, {
      method: "POST"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("port-recheck")
  .description("Re-check port occupancy for a project path without starting process")
  .argument("<path>", "Project path")
  .action(async (projectPath: string, _options: unknown, command: Command) => {
    const api = getApiUrl(command);
    const result = await apiRequest(`${api}/api/projects/port/recheck`, {
      method: "POST",
      body: JSON.stringify({ path: projectPath })
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("port-stop-process")
  .description("Stop listening process occupying a project's resolved port")
  .argument("<id>", "Project id")
  .action(async (projectId: string, _options: unknown, command: Command) => {
    const api = getApiUrl(command);
    const result = await apiRequest(`${api}/api/projects/${projectId}/port/stop-process`, {
      method: "POST"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("file-locks")
  .description("Inspect which processes are locking one file or directory path")
  .argument("<path>", "Target file or directory path")
  .action(async (targetPath: string, _options: unknown, command: Command) => {
    const api = getApiUrl(command);
    const result = await apiRequest(`${api}/api/system/file-locks?path=${encodeURIComponent(targetPath)}`, {
      method: "GET"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("status")
  .description("List project runtime statuses")
  .action(async (_options: unknown, command: Command) => {
    const api = getApiUrl(command);
    const statuses = await apiRequest(`${api}/api/projects/status`, {
      method: "GET"
    });
    process.stdout.write(`${JSON.stringify(statuses, null, 2)}\n`);
  });

program
  .command("logs")
  .description("Get buffered logs by project id")
  .argument("<id>", "Project id")
  .option("--lines <lines>", "Max log lines", "200")
  .action(async (projectId: string, options: { lines: string }, command: Command) => {
    const api = getApiUrl(command);
    const lines = Number.parseInt(options.lines, 10);
    const safeLines = Number.isNaN(lines) ? 200 : Math.max(1, Math.min(2000, lines));
    const result = await apiRequest(`${api}/api/projects/${projectId}/logs?lines=${safeLines}`, {
      method: "GET"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program
  .command("health")
  .description("Probe health for a project by id")
  .argument("<id>", "Project id")
  .action(async (projectId: string, _options: unknown, command: Command) => {
    const api = getApiUrl(command);
    const result = await apiRequest(`${api}/api/projects/${projectId}/health`, {
      method: "GET"
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  process.stderr.write(`${normalizeError(error)}\n`);
  process.exit(1);
});

function getApiUrl(command: Command): string {
  const options = command.optsWithGlobals() as { api?: string };
  return options.api ?? "http://127.0.0.1:7777";
}

async function apiRequest(url: string, init: RequestInit): Promise<unknown> {
  const headers = new Headers(init.headers ?? {});
  headers.set("content-type", "application/json");

  const response = await fetch(url, {
    ...init,
    headers
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`API ${response.status}: ${text}`);
  }

  return response.json();
}

function normalizeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
