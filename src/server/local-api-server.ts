import express from "express";
import cors from "cors";
import http from "node:http";
import https from "node:https";
import net from "node:net";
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

  app.get("/api/system/file-locks", async (req, res) => {
    try {
      const targetPath = String(req.query.path ?? "").trim();
      if (!targetPath) {
        res.status(400).json({ error: "query param `path` is required" });
        return;
      }

      const result = await orchestrator.inspectFileLocks(targetPath);
      res.json(result);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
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

  app.post("/api/projects/cleanup-invalid", async (_req, res) => {
    try {
      const result = await orchestrator.cleanupInvalidProjects();
      res.json(result);
    } catch (error) {
      res.status(400).json({ error: normalizeError(error) });
    }
  });

  app.post("/api/projects/:id/python-env", async (req, res) => {
    try {
      const venvPath = typeof req.body?.venvPath === "string"
        ? req.body.venvPath
        : req.body?.venvPath === null
          ? null
          : undefined;
      const runtime = await orchestrator.setProjectPythonVenv(req.params.id, venvPath);
      res.json(runtime);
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

interface PublicIpProbeResult {
  ip?: string;
  source?: string;
  fetchedAt?: string;
  error?: string;
  localAddress?: string;
  interfaceName?: string;
}

interface PublicIpResult extends PublicIpProbeResult {
  defaultRoute?: PublicIpProbeResult;
  directRoute?: PublicIpProbeResult;
}

interface PublicIpProvider {
  name: string;
  url: string;
  mode: "json" | "text";
  ipPath?: string[];
  priority: number;
}

interface PublicIpAttemptSuccess {
  provider: PublicIpProvider;
  ip: string;
}

type PublicIpAttemptResult =
  | { ok: true; provider: PublicIpProvider; ip: string }
  | { ok: false; provider: PublicIpProvider; error: string };

const PUBLIC_IP_PROVIDERS: PublicIpProvider[] = [
  // Prefer mainland-oriented providers first. They are less likely to be skewed by overseas split routes.
  { name: "ipw", url: "https://4.ipw.cn", mode: "text", priority: 1 },
  { name: "ipip", url: "https://myip.ipip.net", mode: "text", priority: 2 },
  { name: "ipify", url: "https://api64.ipify.org?format=json", mode: "json", ipPath: ["ip"], priority: 4 },
  { name: "ifconfig.me", url: "https://ifconfig.me/ip", mode: "text", priority: 5 },
  { name: "icanhazip", url: "https://ipv4.icanhazip.com", mode: "text", priority: 6 }
];

async function resolvePublicIp(timeoutMs = 1800): Promise<PublicIpResult> {
  const [defaultRoute, directRoute] = await Promise.all([
    resolvePublicIpViaProviders(timeoutMs),
    resolveDirectRoutePublicIp(timeoutMs)
  ]);

  const preferredRoute = defaultRoute.ip ? defaultRoute : directRoute.ip ? directRoute : undefined;
  if (preferredRoute?.ip) {
    return {
      ip: preferredRoute.ip,
      source: preferredRoute.source,
      fetchedAt: preferredRoute.fetchedAt,
      defaultRoute,
      directRoute
    };
  }

  const errors = [defaultRoute.error ? `default: ${defaultRoute.error}` : "", directRoute.error ? `direct: ${directRoute.error}` : ""]
    .filter(Boolean)
    .join("; ");

  return {
    error: errors || "public ip unavailable",
    defaultRoute,
    directRoute
  };
}

async function resolvePublicIpViaProviders(
  timeoutMs: number,
  binding?: { name: string; address: string }
): Promise<PublicIpProbeResult> {
  const attempts = await Promise.all(
    PUBLIC_IP_PROVIDERS.map(async (provider): Promise<PublicIpAttemptResult> => {
      try {
        const ip = await fetchPublicIpFromProvider(provider, timeoutMs, binding?.address);
        return { ok: true, provider, ip };
      } catch (error) {
        return {
          ok: false,
          provider,
          error: normalizeError(error)
        };
      }
    })
  );

  const successes = attempts.filter((item): item is { ok: true; provider: PublicIpProvider; ip: string } => item.ok);
  if (successes.length === 0) {
    const message = attempts
      .filter((item): item is { ok: false; provider: PublicIpProvider; error: string } => !item.ok)
      .map((item) => `${item.provider.name}: ${item.error}`)
      .join("; ");

    return {
      error: message || "public ip unavailable",
      localAddress: binding?.address,
      interfaceName: binding?.name
    };
  }

  const selected = selectPreferredPublicIp(successes);
  return {
    ip: selected.ip,
    source: selected.source,
    fetchedAt: new Date().toISOString(),
    localAddress: binding?.address,
    interfaceName: binding?.name
  };
}

function selectPreferredPublicIp(successes: PublicIpAttemptSuccess[]): { ip: string; source: string } {
  const providerRank = new Map(PUBLIC_IP_PROVIDERS.map((provider, index) => [provider.name, index]));
  const buckets = new Map<
    string,
    {
      ip: string;
      providers: PublicIpProvider[];
      minPriority: number;
      minRank: number;
    }
  >();

  for (const success of successes) {
    const rank = providerRank.get(success.provider.name) ?? Number.MAX_SAFE_INTEGER;
    const current = buckets.get(success.ip);
    if (!current) {
      buckets.set(success.ip, {
        ip: success.ip,
        providers: [success.provider],
        minPriority: success.provider.priority,
        minRank: rank
      });
      continue;
    }
    current.providers.push(success.provider);
    current.minPriority = Math.min(current.minPriority, success.provider.priority);
    current.minRank = Math.min(current.minRank, rank);
  }

  const sorted = [...buckets.values()].sort((left, right) => {
    if (left.minPriority !== right.minPriority) {
      return left.minPriority - right.minPriority;
    }
    if (left.providers.length !== right.providers.length) {
      return right.providers.length - left.providers.length;
    }
    return left.minRank - right.minRank;
  });

  const winner = sorted[0];
  const providerNames = winner.providers
    .slice()
    .sort((left, right) => {
      if (left.priority !== right.priority) {
        return left.priority - right.priority;
      }
      const leftRank = providerRank.get(left.name) ?? Number.MAX_SAFE_INTEGER;
      const rightRank = providerRank.get(right.name) ?? Number.MAX_SAFE_INTEGER;
      return leftRank - rightRank;
    })
    .map((provider) => provider.name);

  if (providerNames.length <= 1) {
    return { ip: winner.ip, source: providerNames[0] ?? "provider" };
  }
  return {
    ip: winner.ip,
    source: `${providerNames[0]} +${providerNames.length - 1}`
  };
}

async function resolveDirectRoutePublicIp(timeoutMs: number): Promise<PublicIpProbeResult> {
  const candidates = collectNonTunnelIpv4Candidates();
  if (candidates.length === 0) {
    return { error: "no non-tunnel ipv4 interface detected" };
  }

  const failures: string[] = [];
  for (const candidate of candidates) {
    const probe = await resolvePublicIpViaProviders(timeoutMs, {
      name: candidate.name,
      address: candidate.address
    });
    if (probe.ip) {
      return probe;
    }
    failures.push(`${candidate.name}/${candidate.address}: ${probe.error ?? "unknown error"}`);
  }

  return {
    error: failures.join("; ")
  };
}

function collectNonTunnelIpv4Candidates(): Array<{ name: string; address: string; score: number }> {
  const interfaces = os.networkInterfaces();
  const candidatesByAddress = new Map<string, { name: string; address: string; score: number }>();

  for (const [name, infos] of Object.entries(interfaces)) {
    if (!infos || isTunnelInterface(name)) {
      continue;
    }

    for (const info of infos) {
      if (!isIpv4Interface(info) || info.internal) {
        continue;
      }

      const address = info.address.trim();
      if (!address || !isUsableLocalBindAddress(address)) {
        continue;
      }

      const score = scoreInterface(name);
      const existing = candidatesByAddress.get(address);
      if (!existing || score > existing.score) {
        candidatesByAddress.set(address, { name, address, score });
      }
    }
  }

  return [...candidatesByAddress.values()].sort(
    (left, right) => right.score - left.score || left.name.localeCompare(right.name)
  );
}

function isIpv4Interface(info: os.NetworkInterfaceInfo): boolean {
  return info.family === "IPv4";
}

function isTunnelInterface(name: string): boolean {
  return /(tun|tap|utun|wintun|tailscale|wg|wireguard|vpn|ppp|ipsec|zerotier|zt|clash|mihomo|sing-box|v2ray|xray|hysteria|trojan|shadowsocks|proxy|meta|docker|veth|vmware|vbox|virtual|hyper-v|bridge)/i.test(name);
}

function isUsableLocalBindAddress(address: string): boolean {
  return !address.startsWith("169.254.") && !isIpv4InCidr(address, "198.18.0.0", 15);
}

function scoreInterface(name: string): number {
  let score = 0;
  if (/(ethernet|eth|wlan|wi-?fi|en\d+)/i.test(name)) {
    score += 4;
  }
  if (/(docker|veth|vmware|vbox|virtual|hyper-v|bridge|loopback|hamachi)/i.test(name)) {
    score -= 3;
  }
  return score;
}

async function fetchPublicIpFromProvider(
  provider: PublicIpProvider,
  timeoutMs: number,
  localAddress?: string
): Promise<string> {
  const payload = await requestTextFromUrl(
    provider.url,
    provider.mode === "json" ? "application/json" : "text/plain",
    timeoutMs,
    localAddress
  );

  if (provider.mode === "json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new Error(`${provider.name}: invalid json response`);
    }
    const ipPath = provider.ipPath ?? ["ip"];
    const value = readJsonStringPath(parsed, ipPath);
    if (!value) {
      throw new Error(`${provider.name}: invalid response`);
    }
    return sanitizeIp(value);
  }

  return sanitizeIp(payload);
}

function requestTextFromUrl(url: string, accept: string, timeoutMs: number, localAddress?: string): Promise<string> {
  const target = new URL(url);
  const transport = target.protocol === "https:" ? https : http;

  return new Promise((resolve, reject) => {
    let settled = false;
    const settleResolve = (value: string) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const settleReject = (error: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(error);
    };

    const request = transport.request(
      target,
      {
        method: "GET",
        headers: { accept },
        localAddress
      },
      (response) => {
        const statusCode = response.statusCode ?? 0;
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
          if (body.length > 64 * 1024) {
            request.destroy(new Error("response too large"));
          }
        });
        response.on("error", (error) => {
          settleReject(error);
        });
        response.on("end", () => {
          if (statusCode < 200 || statusCode >= 300) {
            settleReject(new Error(`HTTP ${statusCode}`));
            return;
          }
          settleResolve(body);
        });
      }
    );

    const timer = setTimeout(() => {
      request.destroy(new Error("request timeout"));
    }, timeoutMs);
    timer.unref();

    request.on("error", (error) => {
      settleReject(error);
    });
    request.end();
  });
}

function readJsonStringPath(payload: unknown, pathParts: string[]): string | undefined {
  let cursor: unknown = payload;
  for (const part of pathParts) {
    if (!cursor || typeof cursor !== "object" || !(part in cursor)) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return typeof cursor === "string" ? cursor : undefined;
}

function sanitizeIp(rawValue: string): string {
  const value = rawValue.trim();
  if (!value) {
    throw new Error("empty ip response");
  }

  const firstLine = value.split(/\r?\n/, 1)[0]?.trim() ?? "";
  let firstLineIp: string | undefined;
  if (firstLine) {
    const directCandidate = firstLine.replace(/^['"]|['"]$/g, "");
    if (net.isIP(directCandidate) !== 0) {
      if (isPublicInternetIp(directCandidate)) {
        return directCandidate;
      }
      firstLineIp = directCandidate;
    }
  }

  const ipv4Candidates = value.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) ?? [];
  for (const candidate of ipv4Candidates) {
    if (net.isIP(candidate) !== 4) {
      continue;
    }
    if (isPublicInternetIp(candidate)) {
      return candidate;
    }
  }

  const ipv6Candidates = value.match(/\b(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}\b/g) ?? [];
  for (const candidate of ipv6Candidates) {
    if (net.isIP(candidate) !== 6) {
      continue;
    }
    if (isPublicInternetIp(candidate)) {
      return candidate;
    }
  }

  if (firstLineIp) {
    throw new Error(`non-public ip response: ${firstLineIp}`);
  }
  if (firstLine) {
    throw new Error(`invalid ip response: ${firstLine.slice(0, 48)}`);
  }
  throw new Error("invalid ip response");
}

function isPublicInternetIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    return isPublicIpv4(ip);
  }
  if (family === 6) {
    return isPublicIpv6(ip);
  }
  return false;
}

function isPublicIpv4(ip: string): boolean {
  const blockedRanges: Array<[string, number]> = [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4]
  ];
  return !blockedRanges.some(([networkIp, prefix]) => isIpv4InCidr(ip, networkIp, prefix));
}

function isPublicIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === "::1" || normalized === "::") {
    return false;
  }
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) {
    return false;
  }
  if (normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb")) {
    return false;
  }
  if (normalized.startsWith("ff")) {
    return false;
  }
  return true;
}

function isIpv4InCidr(ip: string, networkIp: string, prefixLength: number): boolean {
  const ipValue = ipv4ToInt(ip);
  const networkValue = ipv4ToInt(networkIp);
  if (ipValue === undefined || networkValue === undefined) {
    return false;
  }
  const normalizedPrefix = Math.max(0, Math.min(32, prefixLength));
  if (normalizedPrefix === 0) {
    return true;
  }
  const mask = (0xffffffff << (32 - normalizedPrefix)) >>> 0;
  return (ipValue & mask) === (networkValue & mask);
}

function ipv4ToInt(ip: string): number | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return undefined;
  }
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return undefined;
    }
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      return undefined;
    }
    result = (result << 8) + value;
  }
  return result >>> 0;
}
