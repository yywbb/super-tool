import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import type { FileLockProcessInfo, PortProcessInfo } from "./types.js";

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

export async function inspectFileLockingProcesses(targetPath: string): Promise<FileLockProcessInfo[]> {
  const normalizedTargetPath = await normalizeInspectablePath(targetPath);
  if (process.platform === "win32") {
    return inspectFileLockingProcessesOnWindows(normalizedTargetPath);
  }
  return inspectFileLockingProcessesOnUnix(normalizedTargetPath);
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

async function normalizeInspectablePath(targetPath: string): Promise<string> {
  const trimmed = targetPath.trim();
  if (!trimmed) {
    throw new Error("Target path is required.");
  }

  const normalized = path.resolve(trimmed);

  try {
    await access(normalized);
  } catch {
    throw new Error(`Path not found: ${normalized}`);
  }

  return normalized;
}

async function inspectFileLockingProcessesOnWindows(targetPath: string): Promise<FileLockProcessInfo[]> {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$target = $env:SUPER_TOOL_LOCK_TARGET",
    "if ([string]::IsNullOrWhiteSpace($target)) { throw 'empty target path' }",
    "$target = [System.IO.Path]::GetFullPath($target)",
    "if (-not ([System.Management.Automation.PSTypeName]'SuperTool.RestartManager').Type) {",
    "  Add-Type -Language CSharp -TypeDefinition @'",
    "using System;",
    "using System.Linq;",
    "using System.Runtime.InteropServices;",
    "using FILETIME = System.Runtime.InteropServices.ComTypes.FILETIME;",
    "",
    "namespace SuperTool",
    "{",
    "    public static class RestartManager",
    "    {",
    "        private const int ERROR_MORE_DATA = 234;",
    "",
    "        [StructLayout(LayoutKind.Sequential)]",
    "        public struct RM_UNIQUE_PROCESS",
    "        {",
    "            public int dwProcessId;",
    "            public FILETIME ProcessStartTime;",
    "        }",
    "",
    "        public enum RM_APP_TYPE",
    "        {",
    "            RmUnknownApp = 0,",
    "            RmMainWindow = 1,",
    "            RmOtherWindow = 2,",
    "            RmService = 3,",
    "            RmExplorer = 4,",
    "            RmConsole = 5,",
    "            RmCritical = 1000",
    "        }",
    "",
    "        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]",
    "        public struct RM_PROCESS_INFO",
    "        {",
    "            public RM_UNIQUE_PROCESS Process;",
    "            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]",
    "            public string strAppName;",
    "            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]",
    "            public string strServiceShortName;",
    "            public RM_APP_TYPE ApplicationType;",
    "            public uint AppStatus;",
    "            public uint TSSessionId;",
    "            [MarshalAs(UnmanagedType.Bool)]",
    "            public bool bRestartable;",
    "        }",
    "",
    "        [DllImport(\"rstrtmgr.dll\", CharSet = CharSet.Unicode)]",
    "        private static extern int RmStartSession(out uint pSessionHandle, int dwSessionFlags, string strSessionKey);",
    "",
    "        [DllImport(\"rstrtmgr.dll\")]",
    "        private static extern int RmEndSession(uint pSessionHandle);",
    "",
    "        [DllImport(\"rstrtmgr.dll\", CharSet = CharSet.Unicode)]",
    "        private static extern int RmRegisterResources(",
    "            uint pSessionHandle,",
    "            uint nFiles,",
    "            string[] rgsFilenames,",
    "            uint nApplications,",
    "            [In] RM_UNIQUE_PROCESS[] rgApplications,",
    "            uint nServices,",
    "            string[] rgsServiceNames);",
    "",
    "        [DllImport(\"rstrtmgr.dll\")]",
    "        private static extern int RmGetList(",
    "            uint dwSessionHandle,",
    "            out uint nProcInfoNeeded,",
    "            ref uint nProcInfo,",
    "            [In, Out] RM_PROCESS_INFO[] rgAffectedApps,",
    "            ref uint lpdwRebootReasons);",
    "",
    "        public static RM_PROCESS_INFO[] WhoIsLocking(string path)",
    "        {",
    "            if (string.IsNullOrWhiteSpace(path))",
    "            {",
    "                return Array.Empty<RM_PROCESS_INFO>();",
    "            }",
    "",
    "            uint handle;",
    "            string key = Guid.NewGuid().ToString(\"N\");",
    "            int result = RmStartSession(out handle, 0, key);",
    "            if (result != 0)",
    "            {",
    "                throw new InvalidOperationException(\"RmStartSession failed: \" + result);",
    "            }",
    "",
    "            try",
    "            {",
    "                string[] resources = new[] { path };",
    "                result = RmRegisterResources(handle, (uint)resources.Length, resources, 0, null, 0, null);",
    "                if (result != 0)",
    "                {",
    "                    throw new InvalidOperationException(\"RmRegisterResources failed: \" + result);",
    "                }",
    "",
    "                uint needed = 0;",
    "                uint count = 0;",
    "                uint rebootReasons = 0;",
    "                result = RmGetList(handle, out needed, ref count, null, ref rebootReasons);",
    "                if (result == ERROR_MORE_DATA)",
    "                {",
    "                    var infos = new RM_PROCESS_INFO[needed];",
    "                    count = needed;",
    "                    result = RmGetList(handle, out needed, ref count, infos, ref rebootReasons);",
    "                    if (result == 0)",
    "                    {",
    "                        return infos.Take((int)count).ToArray();",
    "                    }",
    "                }",
    "",
    "                if (result == 0)",
    "                {",
    "                    return Array.Empty<RM_PROCESS_INFO>();",
    "                }",
    "",
    "                throw new InvalidOperationException(\"RmGetList failed: \" + result);",
    "            }",
    "            finally",
    "            {",
    "                RmEndSession(handle);",
    "            }",
    "        }",
    "    }",
    "}",
    "'@",
    "}",
    "",
    "$items = [SuperTool.RestartManager]::WhoIsLocking($target)",
    "$rows = foreach ($item in $items) {",
    "  $pid = [int]$item.Process.dwProcessId",
    "  $proc = $null",
    "  if ($pid -gt 0) {",
    "    try {",
    "      $proc = Get-CimInstance Win32_Process -Filter \"ProcessId = $pid\" -ErrorAction Stop",
    "    } catch {",
    "      $proc = $null",
    "    }",
    "  }",
    "  [PSCustomObject]@{",
    "    pid = $pid",
    "    processName = if ($null -ne $proc) { $proc.Name } else { $null }",
    "    commandLine = if ($null -ne $proc) { $proc.CommandLine } else { $null }",
    "    rmName = $item.strAppName",
    "    serviceName = $item.strServiceShortName",
    "    appType = [int]$item.ApplicationType",
    "    restartable = [bool]$item.bRestartable",
    "  }",
    "}",
    "@($rows) | ConvertTo-Json -Compress"
  ].join("\n");

  let stdout: string;
  try {
    const result = await execFileAsync(
      "powershell",
      ["-NoProfile", "-Command", script],
      {
        env: {
          ...process.env,
          SUPER_TOOL_LOCK_TARGET: targetPath
        }
      }
    );
    stdout = result.stdout;
  } catch (error) {
    throw new Error(`Failed to inspect file locks by Restart Manager: ${normalizeError(error)}`);
  }

  let rawRows: Array<{
    pid?: number;
    processName?: string;
    commandLine?: string;
    rmName?: string;
    serviceName?: string;
    appType?: number;
    restartable?: boolean;
  }>;
  try {
    rawRows = parsePossiblySingleJsonArray<{
      pid?: number;
      processName?: string;
      commandLine?: string;
      rmName?: string;
      serviceName?: string;
      appType?: number;
      restartable?: boolean;
    }>(stdout);
  } catch (error) {
    throw new Error(`Failed to parse file lock result: ${normalizeError(error)}`);
  }
  const lockMap = new Map<number, FileLockProcessInfo>();

  for (const row of rawRows) {
    const pid = asPositiveInteger(row.pid);
    if (!pid) {
      continue;
    }

    const next: FileLockProcessInfo = {
      pid,
      name: normalizeText(row.processName) ?? normalizeText(row.rmName),
      commandLine: normalizeText(row.commandLine),
      serviceName: normalizeText(row.serviceName),
      source: "restart-manager",
      appType: asNonNegativeInteger(row.appType),
      restartable: typeof row.restartable === "boolean" ? row.restartable : undefined
    };

    const existing = lockMap.get(pid);
    if (!existing) {
      lockMap.set(pid, next);
      continue;
    }

    lockMap.set(pid, {
      pid,
      name: existing.name ?? next.name,
      commandLine: existing.commandLine ?? next.commandLine,
      serviceName: existing.serviceName ?? next.serviceName,
      source: existing.source ?? next.source,
      appType: existing.appType ?? next.appType,
      restartable: existing.restartable ?? next.restartable
    });
  }

  return [...lockMap.values()];
}

async function inspectFileLockingProcessesOnUnix(targetPath: string): Promise<FileLockProcessInfo[]> {
  let stdout: string;
  try {
    const result = await execFileAsync("lsof", ["-nP", "-F", "pc", "--", targetPath]);
    stdout = result.stdout;
  } catch (error) {
    const errorCode = (error as NodeJS.ErrnoException).code;
    if (errorCode === "ENOENT") {
      throw new Error("File lock inspection on non-Windows requires `lsof` to be installed.");
    }
    throw new Error(`Failed to inspect file locks by lsof: ${normalizeError(error)}`);
  }

  const pids = new Set<number>();
  const commandByPid = new Map<number, string>();
  let currentPid: number | undefined;

  for (const line of stdout.split(/\r?\n/)) {
    if (!line) {
      continue;
    }

    const field = line[0];
    const value = line.slice(1).trim();
    if (!value) {
      continue;
    }

    if (field === "p") {
      const pid = Number.parseInt(value, 10);
      if (Number.isInteger(pid) && pid > 0) {
        pids.add(pid);
        currentPid = pid;
      }
      continue;
    }

    if (field === "c" && currentPid) {
      commandByPid.set(currentPid, value);
    }
  }

  const details = await Promise.all(
    [...pids].map(async (pid) => describeProcessByPid(pid))
  );

  return details
    .filter((item): item is PortProcessInfo => Boolean(item))
    .map((item) => ({
      pid: item.pid,
      name: item.name ?? normalizeText(commandByPid.get(item.pid)),
      commandLine: item.commandLine,
      source: "lsof"
    }));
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

function parsePossiblySingleJsonArray<T>(content: string): T[] {
  const raw = content.trim();
  if (!raw || raw === "null") {
    return [];
  }

  const parsed = JSON.parse(raw) as unknown;
  return Array.isArray(parsed) ? (parsed as T[]) : [parsed as T];
}

function asPositiveInteger(value: unknown): number | undefined {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string"
      ? Number.parseInt(value, 10)
      : Number.NaN;
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return undefined;
  }
  return parsed;
}

function asNonNegativeInteger(value: unknown): number | undefined {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string"
      ? Number.parseInt(value, 10)
      : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < 0) {
    return undefined;
  }
  return parsed;
}

function normalizeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
