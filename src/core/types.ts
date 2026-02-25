export type KnownProjectType = "java" | "vue" | "react" | "python";
export type ProjectType = KnownProjectType | (string & {});

export type PackageManager = "npm" | "pnpm" | "yarn";

export type RuntimeStatus = "stopped" | "starting" | "running" | "error";
export type HealthStatus = "unknown" | "healthy" | "unhealthy";

export type StreamKind = "stdout" | "stderr";

export interface ProjectInfo {
  id: string;
  name: string;
  path: string;
  type: ProjectType;
  pythonVenvPath?: string;
  packageManager?: PackageManager;
  script?: string;
  desiredPort?: number;
}

export interface ScanHistoryEntry {
  id: number;
  workspacePath: string;
  depth: number;
  foundCount: number;
  scannedAt: string;
  projects: ProjectInfo[];
}

export interface CommonCommand {
  id: number;
  name: string;
  commandLine: string;
  projectId?: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  useCount: number;
}

export interface StartSpec {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  commandPreview: string;
  portConfig?: PortConfig;
  healthPaths?: string[];
}

export interface PortConfig {
  preferredPort: number;
  preferredHost?: string;
  envKeys?: string[];
  argTemplate?: string[];
}

export interface RuntimeProject extends ProjectInfo {
  status: RuntimeStatus;
  pid?: number;
  port?: number;
  desiredPort?: number;
  portAutoAdjusted?: boolean;
  startedAt?: string;
  stoppedAt?: string;
  lastExitCode?: number | null;
  lastError?: string;
  healthStatus?: HealthStatus;
  healthCheckUrl?: string;
  healthCheckedAt?: string;
  healthError?: string;
  startSpec?: StartSpec;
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

export interface FileLockProcessInfo {
  pid: number;
  name?: string;
  commandLine?: string;
  serviceName?: string;
  source?: string;
  appType?: number;
  restartable?: boolean;
}

export interface InspectFileLockResult {
  path: string;
  processes: FileLockProcessInfo[];
}

export interface StopPortProcessResult {
  project: RuntimeProject;
  port: number;
  occupiedPids: number[];
  stoppedPids: number[];
}

export interface LogEvent {
  projectId: string;
  stream: StreamKind;
  line: string;
  timestamp: string;
}

export interface StatusEvent {
  projectId: string;
  status: RuntimeStatus;
  pid?: number;
  port?: number;
  exitCode?: number | null;
  error?: string;
  timestamp: string;
}
