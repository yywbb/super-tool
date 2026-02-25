import type { PortProcessInfo, PublicIpRouteInfo, RuntimeProject, RuntimeStatus } from "@/types";

export function isTauriDesktopEnvironment(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function runtimeStatusBadgeClass(status: RuntimeStatus): string {
  switch (status) {
    case "running":
      return "border border-emerald-300 bg-emerald-50 text-emerald-700";
    case "starting":
      return "border border-amber-300 bg-amber-50 text-amber-700";
    case "error":
      return "border border-red-300 bg-red-50 text-red-700";
    default:
      return "border border-slate-300 bg-slate-100 text-slate-700";
  }
}

export function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const scaled = value / Math.pow(1024, index);
  const fixed = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
  return `${scaled.toFixed(fixed)} ${units[index]}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "--";
  }

  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${secs}s`;
  }
  return `${secs}s`;
}

export function describePublicIpRoute(route?: PublicIpRouteInfo): string {
  if (!route) {
    return "--";
  }
  if (route.ip) {
    const source = route.source ? ` (${route.source})` : "";
    const interfaceName = route.interfaceName ? ` | iface ${route.interfaceName}` : "";
    const localAddress = route.localAddress ? ` | local ${route.localAddress}` : "";
    return `${route.ip}${source}${interfaceName}${localAddress}`;
  }
  if (route.error) {
    return "不可用";
  }
  return "--";
}

export async function copyText(rawValue: string): Promise<void> {
  const value = rawValue.trim();
  if (!value) {
    throw new Error("empty copy value");
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }

  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "0";
  document.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);
  const copied = document.execCommand("copy");
  document.body.removeChild(textarea);
  if (!copied) {
    throw new Error("copy command failed");
  }
}

export function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength - 3)}...`;
}

export function isNodeModulesProjectPath(projectPath: string): boolean {
  return /[\\/]+node_modules(?:[\\/]|$)/i.test(projectPath.trim());
}

export function buildPortProcessConfirmDescription(port: number, processes: PortProcessInfo[]): string {
  const preview = processes.slice(0, 5).map((item, index) => {
    const name = item.name ?? "未知进程";
    const commandLine = item.commandLine ? ` | ${truncate(item.commandLine, 120)}` : "";
    return `${index + 1}. PID ${item.pid} | ${name}${commandLine}`;
  });
  const omitted = processes.length - preview.length;
  const omittedLine = omitted > 0 ? [`... 另有 ${omitted} 个进程未展开`] : [];

  return [
    `确认结束占用端口 :${port} 的监听进程？`,
    "",
    "检测到进程：",
    ...preview,
    ...omittedLine
  ].join("\n");
}

export function buildScanConfirmDescription(workspacePath: string): string {
  const normalized = workspacePath.trim();
  const warned = /[\\/]+node_modules(?:[\\/]|$)/i.test(normalized);
  const warning = warned
    ? [
      "",
      "警告：路径位于 node_modules 目录内，通常不是可管理项目目录。"
    ]
    : [];

  return [
    `确认扫描目录：${normalized}？`,
    "扫描完成后可选择要添加到列表的项目。",
    ...warning
  ].join("\n");
}

export function buildCleanupInvalidProjectsConfirmDescription(projects: RuntimeProject[]): string {
  const runningCount = projects.filter((item) => item.status === "running" || item.status === "starting").length;
  const preview = projects.slice(0, 5).map((item, index) => {
    return `${index + 1}. ${item.name} | ${truncate(item.path, 120)}`;
  });
  const omitted = projects.length - preview.length;
  const omittedLine = omitted > 0 ? [`... 另有 ${omitted} 项未展开`] : [];
  const runningLine = runningCount > 0 ? [`注意：其中 ${runningCount} 项正在运行，会先停止再移除。`, ""] : [];

  return [
    `检测到 ${projects.length} 个疑似误扫项目（路径位于 node_modules）。`,
    "确认批量移除这些项目？",
    "仅从工具列表移除，不会删除源码文件。",
    "",
    ...runningLine,
    "示例：",
    ...preview,
    ...omittedLine
  ].join("\n");
}
