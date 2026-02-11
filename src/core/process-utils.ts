import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { PortProcessInfo } from "./types.js";

const execFileAsync = promisify(execFile);
const STOP_TIMEOUT_MS = 8000;
const POLL_INTERVAL_MS = 200;

export function isPidAlive(pid: number | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) {
    return false;
  }

  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM") {
      return true;
    }
    return false;
  }
}

export async function stopProcessByPid(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error(`Invalid pid: ${pid}`);
  }

  if (!isPidAlive(pid)) {
    return;
  }

  if (process.platform === "win32") {
    try {
      await execFileAsync("taskkill", ["/PID", String(pid), "/T", "/F"]);
    } catch (error) {
      if (isPidAlive(pid)) {
        throw error;
      }
    }
    return;
  }

  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") {
      return;
    }
    throw error;
  }
  const exitedByTerm = await waitForExit(pid, STOP_TIMEOUT_MS);
  if (exitedByTerm) {
    return;
  }

  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") {
      return;
    }
    throw error;
  }
  await waitForExit(pid, STOP_TIMEOUT_MS);
}

export async function findListeningPidsByPort(port: number): Promise<number[]> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid port: ${port}`);
  }

  if (process.platform === "win32") {
    return findListeningPidsByPortOnWindows(port);
  }

  return findListeningPidsByPortOnUnix(port);
}

export async function inspectListeningProcessesByPort(port: number): Promise<PortProcessInfo[]> {
  const pids = await findListeningPidsByPort(port);
  const detailed = await Promise.all(
    pids.map(async (pid) => describeProcessByPid(pid))
  );

  return detailed.filter((item): item is PortProcessInfo => Boolean(item));
}

export async function stopProcessesByPort(port: number): Promise<{
  port: number;
  occupiedPids: number[];
  stoppedPids: number[];
}> {
  const occupiedPids = await findListeningPidsByPort(port);
  const stoppedPids: number[] = [];

  for (const pid of occupiedPids) {
    await stopProcessByPid(pid);
    stoppedPids.push(pid);
  }

  return {
    port,
    occupiedPids,
    stoppedPids
  };
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) {
      return true;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  return !isPidAlive(pid);
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      resolve();
    }, ms);
    timer.unref();
  });
}

async function findListeningPidsByPortOnWindows(port: number): Promise<number[]> {
  const { stdout } = await execFileAsync("netstat", ["-ano", "-p", "TCP"]);
  const pids = new Set<number>();

  for (const line of stdout.split(/\r?\n/)) {
    const normalized = line.trim();
    if (!normalized) {
      continue;
    }

    const segments = normalized.split(/\s+/);
    if (segments.length < 5) {
      continue;
    }

    const protocol = segments[0].toUpperCase();
    const localAddress = segments[1];
    const state = segments[3].toUpperCase();
    const pidRaw = segments[4];

    if (protocol !== "TCP" || state !== "LISTENING") {
      continue;
    }

    const localPort = extractPort(localAddress);
    if (localPort !== port) {
      continue;
    }

    const pid = Number.parseInt(pidRaw, 10);
    if (Number.isInteger(pid) && pid > 0) {
      pids.add(pid);
    }
  }

  return [...pids];
}

async function findListeningPidsByPortOnUnix(port: number): Promise<number[]> {
  try {
    const { stdout } = await execFileAsync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]);
    return parsePidLines(stdout);
  } catch {
    // Fall back to ss when lsof is missing or fails.
  }

  const { stdout } = await execFileAsync("ss", ["-ltnp"]);
  const pids = new Set<number>();

  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s*LISTEN\s+\d+\s+\d+\s+(\S+)\s+\S+\s*(.*)$/);
    if (!match) {
      continue;
    }

    const localAddress = match[1];
    const processInfo = match[2] ?? "";
    if (extractPort(localAddress) !== port) {
      continue;
    }

    for (const pidMatch of processInfo.matchAll(/pid=(\d+)/g)) {
      const pid = Number.parseInt(pidMatch[1], 10);
      if (Number.isInteger(pid) && pid > 0) {
        pids.add(pid);
      }
    }
  }

  return [...pids];
}

function parsePidLines(content: string): number[] {
  const pids = new Set<number>();
  for (const line of content.split(/\r?\n/)) {
    const value = line.trim();
    if (!value) {
      continue;
    }
    const pid = Number.parseInt(value, 10);
    if (Number.isInteger(pid) && pid > 0) {
      pids.add(pid);
    }
  }
  return [...pids];
}

function extractPort(endpoint: string): number | undefined {
  const bracketIpv6 = endpoint.match(/^\[[^\]]+\]:(\d+)$/);
  const rawPort = bracketIpv6
    ? bracketIpv6[1]
    : endpoint.slice(endpoint.lastIndexOf(":") + 1);

  if (!/^\d+$/.test(rawPort)) {
    return undefined;
  }

  const parsed = Number.parseInt(rawPort, 10);
  if (Number.isNaN(parsed) || parsed <= 0 || parsed > 65535) {
    return undefined;
  }
  return parsed;
}

async function describeProcessByPid(pid: number): Promise<PortProcessInfo | undefined> {
  if (process.platform === "win32") {
    return describeProcessByPidOnWindows(pid);
  }
  return describeProcessByPidOnUnix(pid);
}

async function describeProcessByPidOnWindows(pid: number): Promise<PortProcessInfo | undefined> {
  const script = [
    `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}"`,
    "if ($null -eq $p) { exit 0 }",
    "$p | Select-Object ProcessId, Name, CommandLine | ConvertTo-Json -Compress"
  ].join("; ");

  try {
    const { stdout } = await execFileAsync("powershell", [
      "-NoProfile",
      "-Command",
      script
    ]);
    const raw = stdout.trim();
    if (raw) {
      const parsed = JSON.parse(raw) as {
        ProcessId?: number;
        Name?: string;
        CommandLine?: string;
      };
      const processId = Number(parsed.ProcessId ?? pid);
      if (Number.isInteger(processId) && processId > 0) {
        return {
          pid: processId,
          name: normalizeText(parsed.Name),
          commandLine: normalizeText(parsed.CommandLine)
        };
      }
    }
  } catch {
    // Fall back to tasklist when CIM/PowerShell cannot return details.
  }

  try {
    const { stdout } = await execFileAsync("tasklist", [
      "/FI",
      `PID eq ${pid}`,
      "/FO",
      "CSV",
      "/NH"
    ]);
    const line = stdout
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .find((entry) => entry.length > 0 && !entry.toUpperCase().startsWith("INFO:"));
    if (!line) {
      return undefined;
    }

    const first = line.match(/^"([^"]+)","(\d+)"/);
    const parsedPid = first ? Number.parseInt(first[2], 10) : pid;
    return {
      pid: Number.isInteger(parsedPid) && parsedPid > 0 ? parsedPid : pid,
      name: first?.[1] || undefined
    };
  } catch {
    return { pid };
  }
}

async function describeProcessByPidOnUnix(pid: number): Promise<PortProcessInfo | undefined> {
  try {
    const { stdout } = await execFileAsync("ps", [
      "-p",
      String(pid),
      "-o",
      "pid=,comm=,args="
    ]);
    const line = stdout
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .find((entry) => entry.length > 0);
    if (!line) {
      return undefined;
    }

    const match = line.match(/^(\d+)\s+(\S+)\s*(.*)$/);
    if (!match) {
      return { pid };
    }

    const parsedPid = Number.parseInt(match[1], 10);
    return {
      pid: Number.isInteger(parsedPid) && parsedPid > 0 ? parsedPid : pid,
      name: normalizeText(match[2]),
      commandLine: normalizeText(match[3])
    };
  } catch {
    return { pid };
  }
}

function normalizeText(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim();
  return normalized ? normalized : undefined;
}
