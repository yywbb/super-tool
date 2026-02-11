import express from "express";
import cors from "cors";
import http from "node:http";
import os from "node:os";
import { access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

import { Orchestrator } from "../core/orchestrator.js";
import { LogEvent, RuntimeProject } from "../core/types.js";

export interface LocalApiServer {
  orchestrator: Orchestrator;
  close: () => Promise<void>;
}

export async function startLocalApiServer(host: string, port: number): Promise<LocalApiServer> {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const guiPath = path.join(projectRoot, "web", "dist");
  const hasGui = await pathExists(guiPath);
  const orchestrator = new Orchestrator(projectRoot);
  await orchestrator.init();

  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      service: "super-tool",
      time: new Date().toISOString()
    });
  });

  app.post("/api/system/shutdown", (_req, res) => {
    res.json({
      ok: true,
      shuttingDown: true,
      time: new Date().toISOString()
    });

    const timer = setTimeout(() => {
      void closeServer();
    }, 0);
    timer.unref();
  });

  app.get("/api/system/status", async (_req, res) => {
    const checkedAt = new Date().toISOString();
    const statuses = await orchestrator.refreshStatuses();
    const publicIp = await resolvePublicIp();
    const totalMemory = os.totalmem();
    const freeMemory = os.freemem();
    const usedMemory = Math.max(totalMemory - freeMemory, 0);
    const usagePercent = totalMemory > 0 ? Number(((usedMemory / totalMemory) * 100).toFixed(1)) : 0;
    const processMemory = process.memoryUsage();

    let running = 0;
    let starting = 0;
    let stopped = 0;
    let error = 0;
    for (const project of statuses) {
      switch (project.status) {
        case "running":
          running += 1;
          break;
        case "starting":
          starting += 1;
          break;
        case "error":
          error += 1;
          break;
        default:
          stopped += 1;
          break;
      }
    }

    res.json({
      checkedAt,
      service: "super-tool",
      hostname: os.hostname(),
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      processUptimeSec: Math.floor(process.uptime()),
      systemUptimeSec: Math.floor(os.uptime()),
      cpuCount: os.cpus().length,
      loadAverage: os.loadavg().map((value) => Number(value.toFixed(2))),
      memory: {
        totalBytes: totalMemory,
        freeBytes: freeMemory,
        usedBytes: usedMemory,
        usagePercent,
        rssBytes: processMemory.rss,
        heapUsedBytes: processMemory.heapUsed,
        heapTotalBytes: processMemory.heapTotal
      },
      publicIp,
      projects: {
        total: statuses.length,
        running,
        starting,
        stopped,
        error
      }
    });
  });

  app.get("/api/projects/status", async (_req, res) => {
    const statuses = await orchestrator.refreshStatuses();
    res.json(statuses);
  });

  app.get("/api/projects/scan", async (req, res) => {
    const workspacePath = String(req.query.path ?? "").trim();
    const depth = Number(req.query.depth ?? 3);
    if (!workspacePath) {
      res.status(400).json({ error: "query param `path` is required" });
      return;
    }

    const projects = await orchestrator.scanProjects(workspacePath, Number.isFinite(depth) ? depth : 3);
    res.json(projects);
  });

  app.get("/api/scans/history", (req, res) => {
    const limit = Number(req.query.limit ?? 20);
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(500, limit)) : 20;
    res.json(orchestrator.listScanHistory(safeLimit));
  });

  app.get("/api/commands", (req, res) => {
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
    res.json(orchestrator.listCommonCommands(projectId));
  });

  app.post("/api/commands", async (req, res) => {
    try {
      const name = String(req.body?.name ?? "").trim();
      const commandLine = String(req.body?.commandLine ?? "").trim();
      const projectId = typeof req.body?.projectId === "string" && req.body.projectId.trim()
        ? req.body.projectId.trim()
        : undefined;
      const description = typeof req.body?.description === "string" ? req.body.description : undefined;

      const created = await orchestrator.createCommonCommand({
        name,
        commandLine,
        projectId,
        description
      });
      res.status(201).json(created);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.patch("/api/commands/:id", async (req, res) => {
    try {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) {
        res.status(400).json({ error: "invalid command id" });
        return;
      }

      const patch: {
        name?: string;
        commandLine?: string;
        projectId?: string | null;
        description?: string | null;
      } = {};
      if (typeof req.body?.name === "string") {
        patch.name = req.body.name;
      }
      if (typeof req.body?.commandLine === "string") {
        patch.commandLine = req.body.commandLine;
      }
      if (req.body?.projectId === null) {
        patch.projectId = null;
      } else if (typeof req.body?.projectId === "string") {
        patch.projectId = req.body.projectId.trim() || null;
      }
      if (req.body?.description === null) {
        patch.description = null;
      } else if (typeof req.body?.description === "string") {
        patch.description = req.body.description;
      }

      const updated = await orchestrator.updateCommonCommand(id, patch);
      if (!updated) {
        res.status(404).json({ error: `command ${id} not found` });
        return;
      }
      res.json(updated);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.post("/api/commands/:id/use", async (req, res) => {
    try {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) {
        res.status(400).json({ error: "invalid command id" });
        return;
      }
      const updated = await orchestrator.useCommonCommand(id);
      if (!updated) {
        res.status(404).json({ error: `command ${id} not found` });
        return;
      }
      res.json(updated);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.delete("/api/commands/:id", async (req, res) => {
    try {
      const id = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(id)) {
        res.status(400).json({ error: "invalid command id" });
        return;
      }
      const deleted = await orchestrator.deleteCommonCommand(id);
      if (!deleted) {
        res.status(404).json({ error: `command ${id} not found` });
        return;
      }
      res.json({ deleted: true, id });
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.delete("/api/scans/history/:id", async (req, res) => {
    try {
      const historyId = Number.parseInt(req.params.id, 10);
      if (Number.isNaN(historyId)) {
        res.status(400).json({ error: "invalid history id" });
        return;
      }
      const deleted = await orchestrator.deleteScanHistory(historyId);
      res.json({ deleted, id: historyId });
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.delete("/api/scans/history", async (req, res) => {
    try {
      const workspacePath = typeof req.query.path === "string" ? req.query.path : undefined;
      const removed = await orchestrator.clearScanHistory(workspacePath);
      res.json({ removed });
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.post("/api/projects/start", async (req, res) => {
    try {
      const projectPath = String(req.body?.path ?? "").trim();
      if (!projectPath) {
        res.status(400).json({ error: "body.path is required" });
        return;
      }
      const runtime = await orchestrator.startProject(projectPath);
      res.status(201).json(runtime);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.post("/api/projects/port/recheck", async (req, res) => {
    try {
      const projectPath = String(req.body?.path ?? "").trim();
      if (!projectPath) {
        res.status(400).json({ error: "body.path is required" });
        return;
      }
      const runtime = await orchestrator.recheckProjectPort(projectPath);
      res.json(runtime);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.post("/api/projects/:id/port/stop-process", async (req, res) => {
    try {
      const result = await orchestrator.stopPortProcess(req.params.id);
      res.json(result);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.get("/api/projects/:id/port/processes", async (req, res) => {
    try {
      const result = await orchestrator.inspectPortProcess(req.params.id);
      res.json(result);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.post("/api/projects/register", async (req, res) => {
    try {
      const projectPath = String(req.body?.path ?? "").trim();
      if (!projectPath) {
        res.status(400).json({ error: "body.path is required" });
        return;
      }
      const runtime = await orchestrator.registerProject(projectPath);
      res.status(201).json(runtime);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.delete("/api/projects/:id", async (req, res) => {
    try {
      const removed = await orchestrator.unregisterProject(req.params.id);
      if (!removed) {
        res.status(404).json({ error: `project ${req.params.id} not found` });
        return;
      }
      res.json({ removed: true, id: req.params.id });
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.post("/api/projects/:id/stop", async (req, res) => {
    try {
      const runtime = await orchestrator.stopProject(req.params.id);
      res.json(runtime);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.post("/api/projects/:id/restart", async (req, res) => {
    try {
      const runtime = await orchestrator.restartProject(req.params.id);
      res.json(runtime);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.get("/api/projects/:id/logs", (req, res) => {
    const lines = Number(req.query.lines ?? 200);
    const safeLines = Number.isFinite(lines) ? Math.max(1, Math.min(2000, lines)) : 200;
    res.json(orchestrator.getLogs(req.params.id, safeLines));
  });

  app.get("/api/projects/:id/health", async (req, res) => {
    try {
      const runtime = await orchestrator.checkProjectHealth(req.params.id);
      res.json(runtime);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  if (hasGui) {
    app.use("/", express.static(guiPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(guiPath, "index.html"));
    });
  } else {
    app.get("/", (_req, res) => {
      res.status(503).send(`
        <html>
          <head><title>Super Tool GUI</title></head>
          <body style="font-family: sans-serif; padding: 24px;">
            <h1>GUI build is missing</h1>
            <p>Run <code>npm run build:web</code> then restart server, or use <code>npm run dev:web</code> for frontend dev.</p>
          </body>
        </html>
      `);
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: "/ws" });
  const subscriptions = new Map<WebSocket, string | null>();
  let closePromise: Promise<void> | null = null;

  const broadcast = (payload: object, projectId?: string): void => {
    const body = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client.readyState !== WebSocket.OPEN) {
        continue;
      }
      const subscribed = subscriptions.get(client) ?? null;
      if (!subscribed || !projectId || subscribed === projectId) {
        client.send(body);
      }
    }
  };

  wss.on("connection", (socket) => {
    subscriptions.set(socket, null);

    socket.on("message", (raw) => {
      try {
        const message = JSON.parse(raw.toString()) as { type?: string; projectId?: string };
        if (message.type === "subscribe") {
          subscriptions.set(socket, message.projectId ?? null);
        }
      } catch {
        // Ignore malformed ws messages.
      }
    });

    socket.on("close", () => {
      subscriptions.delete(socket);
    });
  });

  orchestrator.on("log", (event: LogEvent) => {
    broadcast({ type: "log", data: event }, event.projectId);
  });

  orchestrator.on("status", (runtime: RuntimeProject) => {
    broadcast({ type: "status", data: runtime }, runtime.id);
  });

  await new Promise<void>((resolve) => {
    server.listen(port, host, () => resolve());
  });

  const closeServer = async (): Promise<void> => {
    if (closePromise) {
      return closePromise;
    }

    closePromise = (async () => {
      await new Promise<void>((resolve, reject) => {
        wss.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });

      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });

      await orchestrator.close();
    })();

    return closePromise;
  };

  return {
    orchestrator,
    close: closeServer
  };
}

function normalizeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

interface PublicIpResult {
  ip?: string;
  source?: string;
  fetchedAt?: string;
  error?: string;
}

const PUBLIC_IP_PROVIDERS: Array<{ name: string; url: string; mode: "json" | "text" }> = [
  { name: "ipify", url: "https://api64.ipify.org?format=json", mode: "json" },
  { name: "ifconfig.me", url: "https://ifconfig.me/ip", mode: "text" },
  { name: "icanhazip", url: "https://ipv4.icanhazip.com", mode: "text" }
];

async function resolvePublicIp(timeoutMs = 1800): Promise<PublicIpResult> {
  const attempts = PUBLIC_IP_PROVIDERS.map(async (provider) => {
    try {
      const ip = await fetchPublicIpFromProvider(provider, timeoutMs);
      return { ip, source: provider.name };
    } catch (error) {
      throw new Error(`${provider.name}: ${normalizeError(error)}`);
    }
  });

  try {
    const resolved = await Promise.any(attempts);
    return {
      ip: resolved.ip,
      source: resolved.source,
      fetchedAt: new Date().toISOString()
    };
  } catch (error) {
    let message = "public ip unavailable";
    if (typeof AggregateError !== "undefined" && error instanceof AggregateError && error.errors.length > 0) {
      message = error.errors
        .map((entry) => normalizeError(entry))
        .join("; ");
    } else {
      message = normalizeError(error);
    }

    return {
      error: message
    };
  }
}

async function fetchPublicIpFromProvider(
  provider: { name: string; url: string; mode: "json" | "text" },
  timeoutMs: number
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  timer.unref();

  try {
    const response = await fetch(provider.url, {
      signal: controller.signal,
      headers: {
        accept: provider.mode === "json" ? "application/json" : "text/plain"
      }
    });

    if (!response.ok) {
      throw new Error(`${provider.name}: HTTP ${response.status}`);
    }

    if (provider.mode === "json") {
      const payload = (await response.json()) as { ip?: unknown };
      if (typeof payload.ip !== "string") {
        throw new Error(`${provider.name}: invalid response`);
      }
      return sanitizeIp(payload.ip);
    }

    return sanitizeIp(await response.text());
  } finally {
    clearTimeout(timer);
  }
}

function sanitizeIp(rawValue: string): string {
  const value = rawValue.trim();
  if (!value) {
    throw new Error("empty ip response");
  }

  const compact = value.split("\n")[0].trim();
  if (!compact) {
    throw new Error("empty ip response");
  }

  return compact;
}
