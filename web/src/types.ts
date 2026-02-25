export type RuntimeStatus = "stopped" | "starting" | "running" | "error";
export type HealthStatus = "unknown" | "healthy" | "unhealthy";
export type StreamKind = "stdout" | "stderr";
export type ProjectStatusFilter = RuntimeStatus | "all";
export type SidebarView = "projects" | "scan" | "commands" | "system";

export const PROJECT_ROW_HEIGHT = 60;
export const PROJECT_LIST_OVERSCAN = 8;
export const GLOBAL_PROJECT_VALUE = "__global__";
export const TOAST_KEEP_MS = 2800;
export const TOAST_MAX = 5;

export const PROJECT_STATUS_OPTIONS: Array<{ value: ProjectStatusFilter; label: string }> = [
  { value: "all", label: "全部状态" },
  { value: "running", label: "运行中" },
  { value: "starting", label: "启动中" },
  { value: "stopped", label: "已停止" },
  { value: "error", label: "异常" }
];

export interface RuntimeProject {
  id: string;
  name: string;
  path: string;
  type: string;
  pythonVenvPath?: string;
  status?: RuntimeStatus;
  port?: number;
  desiredPort?: number;
  portAutoAdjusted?: boolean;
  healthStatus?: HealthStatus;
  healthCheckUrl?: string;
}

export interface PortProcessInfo {
  pid: number;
  name?: string;
  commandLine?: string;
}

export interface InspectPortProcessResult {
  project: RuntimeProject;
  port: number;
  processes: PortProcessInfo[];
}

export interface StopPortProcessResult {
  project: RuntimeProject;
  port: number;
  occupiedPids: number[];
  stoppedPids: number[];
}

export interface CleanupInvalidProjectsResult {
  matched: number;
  removed: number;
  stopped: number;
  removedIds: string[];
  failed: Array<{
    id: string;
    name: string;
    error: string;
  }>;
}

export interface LogEvent {
  projectId: string;
  stream: StreamKind;
  line: string;
}

export interface WsPayload {
  type: "log" | "status";
  data: LogEvent | RuntimeProject;
}

export interface ScanMessage {
  text: string;
  error?: boolean;
}

export interface ScanHistoryEntry {
  id: number;
  workspacePath: string;
  depth: number;
  foundCount: number;
  scannedAt: string;
  projects: RuntimeProject[];
}

export interface CommonCommand {
  id: number;
  name: string;
  commandLine: string;
  projectId?: string;
  description?: string;
  updatedAt: string;
  lastUsedAt?: string;
  useCount: number;
}

export interface PublicIpRouteInfo {
  ip?: string;
  source?: string;
  fetchedAt?: string;
  error?: string;
  localAddress?: string;
  interfaceName?: string;
}

export interface SystemStatusPayload {
  checkedAt: string;
  service: string;
  hostname: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  processUptimeSec: number;
  systemUptimeSec: number;
  cpuCount: number;
  loadAverage: number[];
  memory: {
    totalBytes: number;
    freeBytes: number;
    usedBytes: number;
    usagePercent: number;
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
  };
  publicIp: PublicIpRouteInfo & {
    defaultRoute?: PublicIpRouteInfo;
    directRoute?: PublicIpRouteInfo;
  };
  projects: {
    total: number;
    running: number;
    starting: number;
    stopped: number;
    error: number;
  };
}
