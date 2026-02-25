import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Maximize2, Minimize2, Minus, X } from "lucide-react";

import { ActionFeedbackButton } from "@/components/action-feedback-button";
import { FeedbackToastStack, type FeedbackToastItem, type FeedbackToastTone } from "@/components/feedback-toast-stack";
import { useModal } from "@/components/modal-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CustomScrollbar } from "@/components/custom-scrollbar";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

type RuntimeStatus = "stopped" | "starting" | "running" | "error";
type HealthStatus = "unknown" | "healthy" | "unhealthy";
type StreamKind = "stdout" | "stderr";
type ProjectStatusFilter = RuntimeStatus | "all";

const PROJECT_ROW_HEIGHT = 76;
const PROJECT_LIST_OVERSCAN = 8;
const PROJECT_STATUS_OPTIONS: Array<{ value: ProjectStatusFilter; label: string }> = [
  { value: "all", label: "全部状态" },
  { value: "running", label: "运行中" },
  { value: "starting", label: "启动中" },
  { value: "stopped", label: "已停止" },
  { value: "error", label: "异常" }
];

interface RuntimeProject {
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

interface PortProcessInfo {
  pid: number;
  name?: string;
  commandLine?: string;
}

interface InspectPortProcessResult {
  project: RuntimeProject;
  port: number;
  processes: PortProcessInfo[];
}

interface StopPortProcessResult {
  project: RuntimeProject;
  port: number;
  occupiedPids: number[];
  stoppedPids: number[];
}

interface CleanupInvalidProjectsResult {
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

interface LogEvent {
  projectId: string;
  stream: StreamKind;
  line: string;
}

interface WsPayload {
  type: "log" | "status";
  data: LogEvent | RuntimeProject;
}

interface ScanMessage {
  text: string;
  error?: boolean;
}

interface ScanHistoryEntry {
  id: number;
  workspacePath: string;
  depth: number;
  foundCount: number;
  scannedAt: string;
  projects: RuntimeProject[];
}

interface CommonCommand {
  id: number;
  name: string;
  commandLine: string;
  projectId?: string;
  description?: string;
  updatedAt: string;
  lastUsedAt?: string;
  useCount: number;
}

interface PublicIpRouteInfo {
  ip?: string;
  source?: string;
  fetchedAt?: string;
  error?: string;
  localAddress?: string;
  interfaceName?: string;
}

interface SystemStatusPayload {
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

const INITIAL_MESSAGE: ScanMessage = { text: "" };
const GLOBAL_PROJECT_VALUE = "__global__";
const TOAST_KEEP_MS = 2800;
const TOAST_MAX = 5;

export function App() {
  const modal = useModal();
  const [workspacePath, setWorkspacePath] = useState("");
  const [scanMessage, setScanMessage] = useState<ScanMessage>(INITIAL_MESSAGE);
  const [scanHistory, setScanHistory] = useState<ScanHistoryEntry[]>([]);
  const [commonCommands, setCommonCommands] = useState<CommonCommand[]>([]);
  const [cmdName, setCmdName] = useState("");
  const [cmdLine, setCmdLine] = useState("");
  const [cmdDesc, setCmdDesc] = useState("");
  const [cmdProjectId, setCmdProjectId] = useState("");
  const [projectsById, setProjectsById] = useState<Record<string, RuntimeProject>>({});
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [projectKeyword, setProjectKeyword] = useState("");
  const [projectStatusFilter, setProjectStatusFilter] = useState<ProjectStatusFilter>("all");
  const [projectTypeFilter, setProjectTypeFilter] = useState("all");
  const [showIssueOnly, setShowIssueOnly] = useState(false);
  const [projectListScrollTop, setProjectListScrollTop] = useState(0);
  const [projectListViewportHeight, setProjectListViewportHeight] = useState(0);
  const [logText, setLogText] = useState("");
  const [systemStatus, setSystemStatus] = useState<SystemStatusPayload | null>(null);
  const [systemStatusError, setSystemStatusError] = useState<string | null>(null);
  const [toastItems, setToastItems] = useState<FeedbackToastItem[]>([]);
  const [isDesktopShell, setIsDesktopShell] = useState(false);
  const [isWindowMaximized, setIsWindowMaximized] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const selectedProjectIdRef = useRef<string | null>(null);
  const projectListRef = useRef<HTMLDivElement>(null);
  const logViewRef = useRef<HTMLDivElement>(null);
  const shouldStickLogBottomRef = useRef(true);
  const toastSeedRef = useRef(1);
  const toastTimersRef = useRef<Map<number, number>>(new Map());
  const lastToastRef = useRef<{ text: string; at: number } | null>(null);

  const projects = useMemo(() => {
    return Object.values(projectsById).sort((a, b) => a.name.localeCompare(b.name));
  }, [projectsById]);
  const suspectedInvalidProjects = useMemo(() => {
    return projects.filter((project) => isNodeModulesProjectPath(project.path));
  }, [projects]);

  const selectedProject = useMemo(() => {
    if (!selectedProjectId) {
      return null;
    }
    return projectsById[selectedProjectId] ?? null;
  }, [projectsById, selectedProjectId]);
  const runningProjectCount = useMemo(
    () =>
      projects.reduce((count, project) => {
        const status = project.status ?? "stopped";
        return status === "running" || status === "starting" ? count + 1 : count;
      }, 0),
    [projects]
  );
  const projectTypeOptions = useMemo(() => {
    const bucket = new Set<string>();
    for (const item of projects) {
      const type = item.type.trim();
      if (type) {
        bucket.add(type);
      }
    }
    return [...bucket].sort((a, b) => a.localeCompare(b));
  }, [projects]);
  const filteredProjects = useMemo(() => {
    const keyword = projectKeyword.trim().toLowerCase();
    return projects.filter((project) => {
      if (projectStatusFilter !== "all" && (project.status ?? "stopped") !== projectStatusFilter) {
        return false;
      }
      if (projectTypeFilter !== "all" && project.type !== projectTypeFilter) {
        return false;
      }
      if (showIssueOnly) {
        const status = project.status ?? "stopped";
        const isIssue = status === "error";
        if (!isIssue) {
          return false;
        }
      }
      if (!keyword) {
        return true;
      }

      const searchable = `${project.name} ${project.path} ${project.id} ${project.type}`.toLowerCase();
      return searchable.includes(keyword);
    });
  }, [projectKeyword, projectStatusFilter, projectTypeFilter, projects, showIssueOnly]);
  const projectListTotalHeight = filteredProjects.length * PROJECT_ROW_HEIGHT;
  const projectListStartIndex = useMemo(() => {
    return Math.max(0, Math.floor(projectListScrollTop / PROJECT_ROW_HEIGHT) - PROJECT_LIST_OVERSCAN);
  }, [projectListScrollTop]);
  const projectListEndIndex = useMemo(() => {
    const viewport = Math.max(projectListViewportHeight, PROJECT_ROW_HEIGHT);
    const visibleCount = Math.ceil(viewport / PROJECT_ROW_HEIGHT) + PROJECT_LIST_OVERSCAN * 2;
    return Math.min(filteredProjects.length, projectListStartIndex + visibleCount);
  }, [filteredProjects.length, projectListStartIndex, projectListViewportHeight]);
  const virtualizedProjects = useMemo(() => {
    return filteredProjects.slice(projectListStartIndex, projectListEndIndex);
  }, [filteredProjects, projectListEndIndex, projectListStartIndex]);
  const projectListOffsetY = projectListStartIndex * PROJECT_ROW_HEIGHT;

  const removeToast = useCallback((id: number) => {
    setToastItems((previous) => previous.filter((item) => item.id !== id));
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
  }, []);

  const pushToast = useCallback(
    (text: string, tone: FeedbackToastTone) => {
      const normalized = text.trim();
      if (!normalized) {
        return;
      }

      const now = Date.now();
      const recent = lastToastRef.current;
      if (recent && recent.text === normalized && now - recent.at < 900) {
        return;
      }
      lastToastRef.current = { text: normalized, at: now };

      const id = toastSeedRef.current;
      toastSeedRef.current += 1;

      setToastItems((previous) => {
        const next = [...previous, { id, text: normalized, tone }];
        return next.slice(Math.max(0, next.length - TOAST_MAX));
      });

      const timer = window.setTimeout(() => {
        removeToast(id);
      }, TOAST_KEEP_MS);
      toastTimersRef.current.set(id, timer);
    },
    [removeToast]
  );

  useEffect(() => {
    selectedProjectIdRef.current = selectedProjectId;
  }, [selectedProjectId]);

  useEffect(() => {
    if (logViewRef.current && shouldStickLogBottomRef.current) {
      logViewRef.current.scrollTop = logViewRef.current.scrollHeight;
    }
  }, [logText]);

  useEffect(() => {
    const element = projectListRef.current;
    if (!element) {
      return;
    }

    const syncHeight = () => {
      setProjectListViewportHeight(element.clientHeight);
    };
    syncHeight();

    const observer = new ResizeObserver(() => {
      syncHeight();
    });
    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, [filteredProjects.length]);

  useEffect(() => {
    return () => {
      for (const timer of toastTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      toastTimersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const element = projectListRef.current;
    if (!element) {
      return;
    }
    element.scrollTop = 0;
    setProjectListScrollTop(0);
  }, [projectKeyword, projectStatusFilter, projectTypeFilter, showIssueOnly]);

  useEffect(() => {
    const text = scanMessage.text.trim();
    if (!text || text.endsWith("...")) {
      return;
    }
    pushToast(text, scanMessage.error ? "error" : "success");
  }, [pushToast, scanMessage]);

  useEffect(() => {
    if (!systemStatusError) {
      return;
    }
    pushToast(systemStatusError, "error");
  }, [pushToast, systemStatusError]);

  useEffect(() => {
    if (!isTauriDesktopEnvironment()) {
      return;
    }

    const appWindow = getCurrentWindow();
    setIsDesktopShell(true);

    let disposed = false;
    let unlisten: (() => void) | undefined;
    const syncWindowState = async () => {
      try {
        const maximized = await appWindow.isMaximized();
        if (!disposed) {
          setIsWindowMaximized(maximized);
        }
      } catch {
        // Ignore window-state errors in non-desktop preview mode.
      }
    };

    void syncWindowState();
    void appWindow.onResized(() => {
      void syncWindowState();
    }).then((fn) => {
      if (disposed) {
        fn();
        return;
      }
      unlisten = fn;
    });

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, []);

  const handleWindowMinimize = useCallback(async () => {
    if (!isDesktopShell) {
      return;
    }

    try {
      await getCurrentWindow().minimize();
    } catch {
      // Ignore minimize errors.
    }
  }, [isDesktopShell]);

  const handleWindowToggleMaximize = useCallback(async () => {
    if (!isDesktopShell) {
      return;
    }

    try {
      const appWindow = getCurrentWindow();
      await appWindow.toggleMaximize();
      setIsWindowMaximized(await appWindow.isMaximized());
    } catch {
      // Ignore maximize toggle errors.
    }
  }, [isDesktopShell]);

  const handleWindowClose = useCallback(async () => {
    if (!isDesktopShell) {
      return;
    }

    try {
      await getCurrentWindow().close();
    } catch {
      // Ignore close errors.
    }
  }, [isDesktopShell]);

  const handleTitlebarDoubleClick = useCallback(() => {
    if (!isDesktopShell) {
      return;
    }

    void handleWindowToggleMaximize();
  }, [handleWindowToggleMaximize, isDesktopShell]);

  const handleTitlebarMouseDown = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (!isDesktopShell || event.button !== 0) {
        return;
      }

      void getCurrentWindow().startDragging();
    },
    [isDesktopShell]
  );

  const handleLogScroll = useCallback(() => {
    const element = logViewRef.current;
    if (!element) {
      return;
    }

    const distanceToBottom = element.scrollHeight - element.clientHeight - element.scrollTop;
    shouldStickLogBottomRef.current = distanceToBottom < 56;
  }, []);

  const mergeProjects = useCallback((incoming: RuntimeProject[]) => {
    if (incoming.length === 0) {
      return;
    }

    setProjectsById((previous) => {
      const next = { ...previous };
      for (const project of incoming) {
        next[project.id] = {
          ...next[project.id],
          ...project
        };
      }
      return next;
    });
  }, []);

  const focusProjectLogs = useCallback(async (projectId: string) => {
    shouldStickLogBottomRef.current = true;
    setSelectedProjectId(projectId);
    selectedProjectIdRef.current = projectId;
    await loadLogs(projectId, setLogText);
    subscribeToProjectLogs(wsRef.current, projectId);
  }, []);

  const refreshStatuses = useCallback(async () => {
    try {
      const statuses = await requestJson<RuntimeProject[]>("/api/projects/status");
      mergeProjects(statuses);
      if (selectedProjectIdRef.current) {
        await loadLogs(selectedProjectIdRef.current, setLogText);
      }
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
      throw error;
    }
  }, [mergeProjects]);

  const refreshCommonCommands = useCallback(async () => {
    try {
      const commands = await requestJson<CommonCommand[]>("/api/commands");
      setCommonCommands(commands);
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
    }
  }, []);

  const refreshSystemStatus = useCallback(async () => {
    try {
      const status = await requestJson<SystemStatusPayload>("/api/system/status");
      setSystemStatus(status);
      setSystemStatusError(null);
    } catch (error) {
      setSystemStatusError(normalizeError(error));
      throw error;
    }
  }, []);

  const startProject = useCallback(
    async (projectPath: string) => {
      try {
        const runtime = await requestJson<RuntimeProject>("/api/projects/start", {
          method: "POST",
          body: JSON.stringify({ path: projectPath })
        });
        mergeProjects([runtime]);
        await focusProjectLogs(runtime.id);
        await refreshStatuses();
      } catch (error) {
        setScanMessage({ text: normalizeError(error), error: true });
        throw error;
      }
    },
    [focusProjectLogs, mergeProjects, refreshStatuses]
  );

  const registerProject = useCallback(
    async (projectPath: string) => {
      const trimmedPath = projectPath.trim();
      if (!trimmedPath) {
        const error = new Error("请先输入项目路径。");
        setScanMessage({ text: error.message, error: true });
        throw error;
      }

      try {
        const runtime = await requestJson<RuntimeProject>("/api/projects/register", {
          method: "POST",
          body: JSON.stringify({ path: trimmedPath })
        });
        mergeProjects([runtime]);
        setScanMessage({ text: `已添加项目: ${runtime.name}` });
        setWorkspacePath(trimmedPath);
      } catch (error) {
        setScanMessage({ text: normalizeError(error), error: true });
        throw error;
      }
    },
    [mergeProjects]
  );

  const stopProject = useCallback(
    async (projectId: string) => {
      try {
        await requestJson<RuntimeProject>(`/api/projects/${projectId}/stop`, {
          method: "POST"
        });
        await refreshStatuses();
      } catch (error) {
        setScanMessage({ text: normalizeError(error), error: true });
        throw error;
      }
    },
    [refreshStatuses]
  );

  const restartProject = useCallback(
    async (projectId: string) => {
      try {
        const runtime = await requestJson<RuntimeProject>(`/api/projects/${projectId}/restart`, {
          method: "POST"
        });
        mergeProjects([runtime]);
        await focusProjectLogs(runtime.id);
        await refreshStatuses();
      } catch (error) {
        setScanMessage({ text: normalizeError(error), error: true });
        throw error;
      }
    },
    [focusProjectLogs, mergeProjects, refreshStatuses]
  );

  const recheckProjectPort = useCallback(
    async (project: RuntimeProject) => {
      try {
        const runtime = await requestJson<RuntimeProject>("/api/projects/port/recheck", {
          method: "POST",
          body: JSON.stringify({ path: project.path })
        });
        mergeProjects([runtime]);
        const desiredPort = runtime.desiredPort ?? runtime.port;
        if (desiredPort && runtime.portAutoAdjusted) {
          setScanMessage({ text: `端口重检完成: ${runtime.name} 自动避让 ${desiredPort} -> ${runtime.port ?? "--"}` });
          return;
        }
        setScanMessage({ text: `端口重检完成: ${runtime.name} 可用端口 ${runtime.port ?? "--"}` });
      } catch (error) {
        setScanMessage({ text: normalizeError(error), error: true });
        throw error;
      }
    },
    [mergeProjects]
  );

  const stopProjectPortProcess = useCallback(
    async (project: RuntimeProject) => {
      const targetPort = project.desiredPort ?? project.port;
      if (!targetPort) {
        const error = new Error("当前项目尚未识别到端口，请先执行“重检端口”。");
        setScanMessage({ text: error.message, error: true });
        throw error;
      }

      try {
        const inspectResult = await requestJson<InspectPortProcessResult>(`/api/projects/${project.id}/port/processes`);
        mergeProjects([inspectResult.project]);
        if (inspectResult.processes.length === 0) {
          await recheckProjectPort(inspectResult.project);
          setScanMessage({ text: `端口 :${inspectResult.port} 当前无监听进程，已自动重检。` });
          return true;
        }

        const confirmed = await modal.confirm({
          title: "停用端口进程",
          description: buildPortProcessConfirmDescription(inspectResult.port, inspectResult.processes),
          confirmLabel: "停用",
          destructive: true,
        });
        if (!confirmed) {
          return false;
        }

        const result = await requestJson<StopPortProcessResult>(`/api/projects/${project.id}/port/stop-process`, {
          method: "POST"
        });
        mergeProjects([result.project]);
        if (result.stoppedPids.length > 0) {
          const desiredPort = result.project.desiredPort ?? result.project.port;
          const adjustedText = desiredPort && result.project.portAutoAdjusted
            ? `，重检后自动避让到 :${result.project.port ?? "--"}`
            : "，重检后端口可用";
          setScanMessage({
            text: `已停用端口 :${result.port} 进程 PID: ${result.stoppedPids.join(", ")}${adjustedText}`
          });
          return true;
        }
        setScanMessage({ text: `端口 :${result.port} 当前无监听进程，已自动重检。` });
        return true;
      } catch (error) {
        setScanMessage({ text: normalizeError(error), error: true });
        throw error;
      }
    },
    [mergeProjects, modal, recheckProjectPort]
  );

  const unregisterProject = useCallback(async (projectId: string, projectName: string) => {
    const confirmed = await modal.confirm({
      title: "移除项目",
      description: `确认移除项目「${projectName}」？\n仅从工具列表移除，不会删除源码文件。`,
      confirmLabel: "移除",
      destructive: true,
    });
    if (!confirmed) {
      return false;
    }

    try {
      await requestJson<{ removed: boolean }>(`/api/projects/${projectId}`, {
        method: "DELETE"
      });
      setProjectsById((previous) => {
        const next = { ...previous };
        delete next[projectId];
        return next;
      });
      if (selectedProjectIdRef.current === projectId) {
        setSelectedProjectId(null);
        selectedProjectIdRef.current = null;
        setLogText("");
      }
      setScanMessage({ text: `已移除项目: ${projectName}` });
      return true;
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
      throw error;
    }
  }, []);

  const scanWorkspace = useCallback(async () => {
    const trimmedPath = workspacePath.trim();
    if (!trimmedPath) {
      const error = new Error("请先输入工作区路径。");
      setScanMessage({ text: error.message, error: true });
      throw error;
    }

    const confirmed = await modal.confirm({
      title: "确认扫描",
      description: buildScanConfirmDescription(trimmedPath),
      confirmLabel: "开始扫描"
    });
    if (!confirmed) {
      return false;
    }

    setScanMessage({ text: "扫描中..." });
    try {
      const projectResults = await requestJson<RuntimeProject[]>(
        `/api/projects/scan?path=${encodeURIComponent(trimmedPath)}&depth=4`
      );

      if (projectResults.length === 0) {
        setScanMessage({ text: "未找到可管理的项目。" });
        await loadScanHistory(setScanHistory);
        return true;
      }

      const selectedKeys = await modal.checklist({
        title: "选择要添加的项目",
        description: `在 ${trimmedPath} 下扫描到 ${projectResults.length} 个项目，请选择要添加到列表的项目：`,
        items: projectResults.map((p) => ({
          key: p.id,
          label: `${p.name}  [${p.type}]`,
          description: p.path,
        })),
        confirmLabel: "添加选中项目",
      });

      if (!selectedKeys || selectedKeys.length === 0) {
        setScanMessage({ text: "已取消，未添加任何项目。" });
        await loadScanHistory(setScanHistory);
        return true;
      }

      const selectedProjects = projectResults.filter((p) =>
        selectedKeys.includes(p.id),
      );
      mergeProjects(selectedProjects);
      setScanMessage({
        text: `已添加 ${selectedProjects.length} / ${projectResults.length} 个项目。`,
      });
      await loadScanHistory(setScanHistory);
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
      throw error;
    }
  }, [mergeProjects, modal, workspacePath]);

  const cleanupInvalidProjects = useCallback(async () => {
    if (suspectedInvalidProjects.length === 0) {
      setScanMessage({ text: "未发现可清理的误扫项目。" });
      return true;
    }

    const confirmed = await modal.confirm({
      title: "清理误扫项目",
      description: buildCleanupInvalidProjectsConfirmDescription(suspectedInvalidProjects),
      confirmLabel: "确认清理",
      destructive: true
    });
    if (!confirmed) {
      return false;
    }

    try {
      const result = await requestJson<CleanupInvalidProjectsResult>("/api/projects/cleanup-invalid", {
        method: "POST"
      });

      if (result.removedIds.length > 0) {
        setProjectsById((previous) => {
          const next = { ...previous };
          for (const projectId of result.removedIds) {
            delete next[projectId];
          }
          return next;
        });

        if (selectedProjectIdRef.current && result.removedIds.includes(selectedProjectIdRef.current)) {
          setSelectedProjectId(null);
          selectedProjectIdRef.current = null;
          setLogText("");
        }
      }

      await refreshStatuses();
      void refreshSystemStatus().catch(() => undefined);

      if (result.failed.length > 0) {
        setScanMessage({
          text: `已清理 ${result.removed} 项，失败 ${result.failed.length} 项。`,
          error: true
        });
        return true;
      }

      if (result.removed === 0) {
        setScanMessage({ text: "未发现可清理的误扫项目。" });
        return true;
      }

      const stoppedHint = result.stopped > 0 ? `，并停止 ${result.stopped} 个运行中的误扫项目` : "";
      setScanMessage({ text: `已清理误扫项目 ${result.removed} 个${stoppedHint}。` });
      return true;
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
      throw error;
    }
  }, [modal, refreshStatuses, refreshSystemStatus, suspectedInvalidProjects]);

  const configurePythonVenv = useCallback(
    async (project: RuntimeProject) => {
      if (project.type !== "python") {
        const error = new Error("仅 Python 项目支持虚拟环境设置。");
        setScanMessage({ text: error.message, error: true });
        throw error;
      }

      const result = await modal.formPrompt({
        title: "设置虚拟环境",
        description: [
          "支持填写虚拟环境目录或 python 可执行文件路径。",
          "相对路径会按项目目录解析。",
          "留空可清除设置，恢复自动检测。"
        ].join("\n"),
        fields: [
          {
            key: "venvPath",
            label: "虚拟环境路径",
            defaultValue: project.pythonVenvPath ?? "",
            placeholder: ".venv 或 D:\\code\\my-app\\.venv"
          }
        ],
        confirmLabel: "保存"
      });
      if (result === null) {
        return false;
      }

      const venvPath = result.venvPath.trim();
      try {
        const updated = await requestJson<RuntimeProject>(`/api/projects/${project.id}/python-env`, {
          method: "POST",
          body: JSON.stringify({
            venvPath: venvPath || null
          })
        });
        mergeProjects([updated]);
        setScanMessage({
          text: venvPath ? `已设置虚拟环境: ${updated.pythonVenvPath ?? venvPath}` : "已清除虚拟环境设置，恢复自动检测。"
        });
        return true;
      } catch (error) {
        setScanMessage({ text: normalizeError(error), error: true });
        throw error;
      }
    },
    [mergeProjects, modal]
  );

  const deleteHistoryItem = useCallback(async (id: number) => {
    try {
      await requestJson<{ deleted: boolean }>(`/api/scans/history/${id}`, {
        method: "DELETE"
      });
      await loadScanHistory(setScanHistory);
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
      throw error;
    }
  }, []);

  const clearHistory = useCallback(async () => {
    if (!(await modal.confirm({
      title: "清空历史",
      description: "确认清空全部扫描历史？",
      confirmLabel: "清空",
      destructive: true,
    }))) {
      return false;
    }

    try {
      await requestJson<{ removed: number }>("/api/scans/history", {
        method: "DELETE"
      });
      await loadScanHistory(setScanHistory);
      setScanMessage({ text: "扫描历史已清空。" });
      return true;
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
      throw error;
    }
  }, []);

  const addCommonCommand = useCallback(async () => {
    const name = cmdName.trim();
    const commandLine = cmdLine.trim();
    if (!name || !commandLine) {
      const error = new Error("常用命令名称和命令内容不能为空。");
      setScanMessage({ text: error.message, error: true });
      throw error;
    }

    try {
      await requestJson<CommonCommand>("/api/commands", {
        method: "POST",
        body: JSON.stringify({
          name,
          commandLine,
          description: cmdDesc.trim() || undefined,
          projectId: cmdProjectId || undefined
        })
      });
      setCmdName("");
      setCmdLine("");
      setCmdDesc("");
      await refreshCommonCommands();
      setScanMessage({ text: `已添加常用命令: ${name}` });
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
      throw error;
    }
  }, [cmdDesc, cmdLine, cmdName, cmdProjectId, refreshCommonCommands]);

  const deleteCommonCommand = useCallback(
    async (id: number, name: string) => {
      if (!(await modal.confirm({
        title: "删除命令",
        description: `确认删除常用命令「${name}」？`,
        confirmLabel: "删除",
        destructive: true,
      }))) {
        return false;
      }

      try {
        await requestJson<{ deleted: boolean }>(`/api/commands/${id}`, {
          method: "DELETE"
        });
        await refreshCommonCommands();
        return true;
      } catch (error) {
        setScanMessage({ text: normalizeError(error), error: true });
        throw error;
      }
    },
    [refreshCommonCommands]
  );

  const editCommonCommand = useCallback(
    async (item: CommonCommand) => {
      const result = await modal.formPrompt({
        title: "编辑常用命令",
        fields: [
          { key: "name", label: "命令名称", defaultValue: item.name },
          { key: "commandLine", label: "命令内容", defaultValue: item.commandLine },
          { key: "description", label: "描述（可留空）", defaultValue: item.description ?? "" },
        ],
        confirmLabel: "保存",
      });
      if (result === null) {
        return false;
      }

      try {
        await requestJson<CommonCommand>(`/api/commands/${item.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: result.name,
            commandLine: result.commandLine,
            description: result.description || null
          })
        });
        await refreshCommonCommands();
        return true;
      } catch (error) {
        setScanMessage({ text: normalizeError(error), error: true });
        throw error;
      }
    },
    [refreshCommonCommands]
  );

  const markCommonCommandUsed = useCallback(
    async (id: number) => {
      try {
        await requestJson<CommonCommand>(`/api/commands/${id}/use`, {
          method: "POST"
        });
        await refreshCommonCommands();
      } catch (error) {
        setScanMessage({ text: normalizeError(error), error: true });
        throw error;
      }
    },
    [refreshCommonCommands]
  );

  const selectProject = useCallback(async (project: RuntimeProject) => {
    await focusProjectLogs(project.id);
  }, [focusProjectLogs]);

  useEffect(() => {
    void refreshStatuses().catch(() => undefined);
    void loadScanHistory(setScanHistory);
    void refreshCommonCommands();
    void refreshSystemStatus().catch(() => undefined);
  }, [refreshStatuses, refreshCommonCommands, refreshSystemStatus]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void refreshSystemStatus().catch(() => undefined);
    }, 30000);

    return () => {
      window.clearInterval(timer);
    };
  }, [refreshSystemStatus]);

  useEffect(() => {
    let isDisposed = false;

    const connect = () => {
      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      const socket = new WebSocket(`${protocol}://${window.location.host}/ws`);
      wsRef.current = socket;

      socket.addEventListener("open", () => {
        if (selectedProjectIdRef.current) {
          subscribeToProjectLogs(socket, selectedProjectIdRef.current);
        }
      });

      socket.addEventListener("message", (event) => {
        try {
          const payload = JSON.parse(event.data) as WsPayload;
          if (payload.type === "status") {
            mergeProjects([payload.data as RuntimeProject]);
            return;
          }

          const logEvent = payload.data as LogEvent;
          if (payload.type === "log" && logEvent.projectId === selectedProjectIdRef.current) {
            setLogText((previous) => {
              if (!previous) {
                return `[${logEvent.stream}] ${logEvent.line}`;
              }
              return `${previous}\n[${logEvent.stream}] ${logEvent.line}`;
            });
          }
        } catch {
          // Ignore malformed payload.
        }
      });

      socket.addEventListener("close", () => {
        wsRef.current = null;
        if (!isDisposed) {
          reconnectTimerRef.current = window.setTimeout(connect, 1000);
        }
      });
    };

    connect();
    return () => {
      isDisposed = true;
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [mergeProjects]);

  const currentProjectLabel = selectedProject
    ? `${selectedProject.name} (${selectedProject.id})`
    : "未选择项目";
  const selectedProjectStatus = selectedProject?.status ?? "stopped";
  const selectedProjectRunning = selectedProjectStatus === "running" || selectedProjectStatus === "starting";
  const selectedCanStopPortProcess = selectedProject
    ? !selectedProjectRunning && Boolean(selectedProject.port ?? selectedProject.desiredPort)
    : false;

  return (
    <div className="relative flex h-[100dvh] min-h-[100dvh] flex-col overflow-hidden">
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95">
        <div className="flex h-12 w-full items-center justify-between gap-3 px-3 md:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div
              data-tauri-drag-region
              className="flex min-w-0 items-center gap-2.5 pr-1"
              onDoubleClick={handleTitlebarDoubleClick}
              onMouseDown={handleTitlebarMouseDown}
            >
              <SuperToolLogo className="h-7 w-7 shrink-0" />
              <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold tracking-tight text-slate-900">Super Tool</p>
                <p className="truncate text-[10px] uppercase tracking-[0.12em] text-slate-500">Runtime Console</p>
              </div>
            </div>
            <div
              data-tauri-drag-region
              className="h-8 flex-1 rounded-sm"
              aria-hidden="true"
              onDoubleClick={handleTitlebarDoubleClick}
              onMouseDown={handleTitlebarMouseDown}
            />
          </div>

          <div className="flex items-center gap-1.5">
            {!isDesktopShell ? (
              <Badge variant="outline" className="hidden border-slate-300 bg-white text-slate-600 md:inline-flex">
                Web Preview
              </Badge>
            ) : null}

            {isDesktopShell ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="最小化窗口"
                  className="titlebar-btn"
                  onClick={() => void handleWindowMinimize()}
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={isWindowMaximized ? "还原窗口" : "最大化窗口"}
                  className="titlebar-btn"
                  onClick={() => void handleWindowToggleMaximize()}
                >
                  {isWindowMaximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  aria-label="关闭窗口"
                  className="titlebar-btn titlebar-btn-close"
                  onClick={() => void handleWindowClose()}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <CustomScrollbar className="relative z-10 flex-1">
        <div className="mx-auto flex w-full max-w-[1320px] flex-col px-4 pb-8 pt-5 md:px-8">
          <header className="mb-2 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
            <div>
              <h1 className="text-3xl font-bold tracking-tight text-slate-900 md:text-4xl">Super Tool</h1>
              <p className="mt-1 text-sm text-slate-600">项目与日志优先视图</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="border-slate-300 bg-white/80">
                总项目 {projects.length}
              </Badge>
              <Badge variant="outline" className="border-emerald-200 bg-emerald-50/80 text-emerald-800">
                运行中 {runningProjectCount}
              </Badge>
              <Badge variant="secondary" className="border border-cyan-200/80 bg-cyan-50 text-cyan-900">
                WebSocket Logs
              </Badge>
            </div>
          </header>

          <details className="mb-4 rounded-lg border border-slate-200/70 bg-white/60 px-3 py-2 backdrop-blur-sm">
            <summary className="flex cursor-pointer list-none items-center gap-3">
              <span className="shrink-0 text-xs font-medium text-slate-500">系统</span>
              <div className="flex flex-1 flex-wrap items-center gap-1.5">
                {systemStatus ? (
                  <>
                    <Badge variant="outline" className="border-slate-200 bg-white/80 text-[11px] text-slate-600">
                      {systemStatus.hostname}
                    </Badge>
                    <Badge variant="outline" className="border-slate-200 bg-white/80 text-[11px] text-slate-600">
                      {systemStatus.platform}/{systemStatus.arch}
                    </Badge>
                    <Badge variant="outline" className="border-slate-200 bg-white/80 text-[11px] text-slate-600">
                      CPU {systemStatus.cpuCount}
                    </Badge>
                    <Badge variant="outline" className="border-slate-200 bg-white/80 text-[11px] text-slate-600">
                      内存 {systemStatus.memory.usagePercent}%
                    </Badge>
                    <Badge variant="outline" className="border-emerald-200 bg-emerald-50/80 text-[11px] text-emerald-700">
                      运行 {systemStatus.projects.running}/{systemStatus.projects.total}
                    </Badge>
                    {systemStatus.projects.error > 0 ? (
                      <Badge variant="outline" className="border-red-200 bg-red-50/80 text-[11px] text-red-700">
                        异常 {systemStatus.projects.error}
                      </Badge>
                    ) : null}
                    <Badge variant="outline" className="border-slate-200 bg-white/80 text-[11px] text-slate-500">
                      IP {systemStatus.publicIp.ip ?? "--"}
                    </Badge>
                  </>
                ) : (
                  <span className="text-[11px] text-slate-400">加载中...</span>
                )}
              </div>
              <ActionFeedbackButton
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 shrink-0 px-1.5 text-[11px]"
                loadingLabel="..."
                successLabel="OK"
                errorLabel="失败"
                onAction={async (event) => {
                  event.stopPropagation();
                  await refreshSystemStatus();
                }}
              >
                刷新
              </ActionFeedbackButton>
            </summary>

            <div className="mt-2 space-y-2 border-t border-slate-200/60 pt-2">
              {systemStatusError ? <p className="text-xs text-red-700">{systemStatusError}</p> : null}

              {systemStatus ? (
                <>
                  <div className="grid gap-2 lg:grid-cols-2">
                    <div className="rounded border border-slate-200 bg-white/80 px-2.5 py-1.5 text-xs text-slate-700">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-medium text-slate-800">公网 IP </span>
                          {systemStatus.publicIp.ip ?? "--"}
                          {systemStatus.publicIp.source ? ` (${systemStatus.publicIp.source})` : ""}
                          <span className="ml-2 text-slate-400">
                            {systemStatus.publicIp.error
                              ? `获取失败`
                              : new Date(systemStatus.publicIp.fetchedAt ?? systemStatus.checkedAt).toLocaleString()}
                          </span>
                        </div>
                        <ActionFeedbackButton
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!systemStatus.publicIp.ip}
                          className="h-6 shrink-0 px-2 text-[11px]"
                          loadingLabel="复制中..."
                          successLabel="已复制"
                          errorLabel="复制失败"
                          onAction={async () => {
                            await copyText(systemStatus.publicIp.ip ?? "");
                          }}
                        >
                          复制 IP
                        </ActionFeedbackButton>
                      </div>
                      <div className="mt-1 break-all text-[11px] text-slate-500">
                        默认出口 {describePublicIpRoute(systemStatus.publicIp.defaultRoute)}
                      </div>
                      <div className="mt-0.5 break-all text-[11px] text-slate-500">
                        直连出口 {describePublicIpRoute(systemStatus.publicIp.directRoute)}
                      </div>
                    </div>
                    <div className="rounded border border-slate-200 bg-white/80 px-2.5 py-1.5 text-xs text-slate-700">
                      <span className="font-medium text-slate-800">内存 </span>
                      {formatBytes(systemStatus.memory.usedBytes)} / {formatBytes(systemStatus.memory.totalBytes)} ({systemStatus.memory.usagePercent}%)
                      <span className="ml-2 text-slate-400">
                        RSS {formatBytes(systemStatus.memory.rssBytes)} | Heap {formatBytes(systemStatus.memory.heapUsedBytes)}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px] text-slate-500">
                    <span>Node {systemStatus.nodeVersion}</span>
                    <span>|</span>
                    <span>运行 {formatDuration(systemStatus.processUptimeSec)}</span>
                    <span>|</span>
                    <span>负载 {systemStatus.loadAverage.join(" / ")}</span>
                  </div>
                </>
              ) : null}
            </div>
          </details>

          <section className="mb-4 grid gap-4 xl:grid-cols-[minmax(420px,0.96fr)_minmax(0,1.34fr)]">
            <Card className="border-white/80 bg-white/85 shadow-xl backdrop-blur-md">
              <CardHeader className="flex flex-row items-start justify-between gap-3 pb-4">
                <div>
                  <CardTitle className="text-base">项目列表</CardTitle>
                  <CardDescription>大规模项目模式：搜索、筛选和紧凑列表浏览。</CardDescription>
                </div>
                <ActionFeedbackButton
                  type="button"
                  size="sm"
                  variant="secondary"
                  loadingLabel="刷新中..."
                  successLabel="已刷新"
                  errorLabel="刷新失败"
                  onAction={async () => {
                    await refreshStatuses();
                  }}
                >
                  刷新状态
                </ActionFeedbackButton>
              </CardHeader>

              <CardContent className="space-y-3">
                <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_130px_120px_auto]">
                  <Input
                    value={projectKeyword}
                    onChange={(event) => setProjectKeyword(event.target.value)}
                    placeholder="按名称 / 路径 / ID 搜索"
                  />
                  <Select
                    value={projectStatusFilter}
                    onValueChange={(value) => setProjectStatusFilter(value as ProjectStatusFilter)}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="状态筛选" />
                    </SelectTrigger>
                    <SelectContent>
                      {PROJECT_STATUS_OPTIONS.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select value={projectTypeFilter} onValueChange={setProjectTypeFilter}>
                    <SelectTrigger>
                      <SelectValue placeholder="类型筛选" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">全部类型</SelectItem>
                      {projectTypeOptions.map((type) => (
                        <SelectItem key={type} value={type}>
                          {type}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant={showIssueOnly ? "default" : "outline"}
                    className="h-10 px-3 text-xs"
                    onClick={() => setShowIssueOnly((previous) => !previous)}
                  >
                    {showIssueOnly ? "仅异常: 开" : "仅异常: 关"}
                  </Button>
                </div>

                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>
                    显示 {filteredProjects.length} / {projects.length} 项
                  </span>
                  <span>行高模式，适配大量项目</span>
                </div>

                {projects.length === 0 ? (
                  <p className="text-sm text-slate-500">还没有项目。先输入工作区路径并扫描。</p>
                ) : filteredProjects.length === 0 ? (
                  <p className="rounded-md border border-slate-200/80 bg-slate-50/70 px-3 py-5 text-sm text-slate-500">
                    当前筛选条件下没有匹配项目。
                  </p>
                ) : (
                  <CustomScrollbar
                    ref={projectListRef}
                    onScroll={(event) => {
                      setProjectListScrollTop(event.currentTarget.scrollTop);
                    }}
                    className="h-[67vh] min-h-[400px] rounded-md border border-slate-200/80 bg-white/70"
                  >
                    <div
                      style={{
                        height: `${projectListTotalHeight}px`,
                        minHeight: "100%"
                      }}
                    >
                      <div
                        className="divide-y divide-slate-200/70"
                        style={{
                          transform: `translateY(${projectListOffsetY}px)`
                        }}
                      >
                        {virtualizedProjects.map((project) => {
                          const status = project.status ?? "stopped";
                          const displayedPort = project.port ?? project.desiredPort;
                          const isSelected = project.id === selectedProjectId;

                          return (
                            <button
                              key={project.id}
                              type="button"
                              className={cn(
                                "grid h-[76px] w-full cursor-pointer grid-cols-[minmax(0,1fr)_86px] items-center gap-2 px-3 text-left transition-colors",
                                "md:grid-cols-[minmax(0,1.25fr)_96px_92px]",
                                isSelected ? "bg-emerald-50/70" : "bg-white/60 hover:bg-slate-50/80"
                              )}
                              onClick={() => void selectProject(project)}
                            >
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold text-slate-900">{project.name}</p>
                                <p className="truncate text-xs text-slate-600">{project.path}</p>
                                <p className="mt-0.5 text-[11px] uppercase tracking-wide text-slate-400">{project.type}</p>
                              </div>
                              <Badge className={cn("justify-center", runtimeStatusBadgeClass(status))}>{status}</Badge>
                              <p className="hidden text-right text-xs font-medium text-slate-700 md:block">
                                {displayedPort ? `:${displayedPort}` : "--"}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </CustomScrollbar>
                )}
              </CardContent>
            </Card>

            <Card className="border-emerald-100/90 bg-white/88 shadow-xl ring-1 ring-emerald-100/70 backdrop-blur-md">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">项目详情与日志</CardTitle>
                <CardDescription className="truncate">{currentProjectLabel}</CardDescription>
              </CardHeader>

              <CardContent className="space-y-3">
                {selectedProject ? (
                  <>
                    <div className="rounded-lg border border-emerald-100 bg-emerald-50/40 px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge className={runtimeStatusBadgeClass(selectedProjectStatus)}>{selectedProjectStatus}</Badge>
                        <Badge variant="outline" className="border-slate-300 bg-white/80 text-slate-600">
                          类型 {selectedProject.type}
                        </Badge>
                        <Badge variant="outline" className="border-slate-300 bg-white/80 text-slate-600">
                          端口 {selectedProject.port ?? selectedProject.desiredPort ?? "--"}
                        </Badge>
                      </div>
                      <div className="mt-2 flex items-start gap-2">
                        <p className="min-w-0 flex-1 break-all text-xs text-slate-600">{selectedProject.path}</p>
                        <ActionFeedbackButton
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-6 shrink-0 px-2 text-[11px]"
                          loadingLabel="复制中..."
                          successLabel="已复制"
                          errorLabel="复制失败"
                          onAction={async () => {
                            await copyText(selectedProject.path);
                          }}
                        >
                          复制路径
                        </ActionFeedbackButton>
                      </div>
                      <p className="mt-1 break-all text-xs text-slate-600">
                        URL:{" "}
                        {selectedProject.healthCheckUrl ? (
                          <a
                            href={selectedProject.healthCheckUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-cyan-700 underline-offset-2 hover:underline"
                          >
                            {selectedProject.healthCheckUrl}
                          </a>
                        ) : (
                          "--"
                        )}
                      </p>
                      {selectedProject.type === "python" ? (
                        <p className="mt-1 break-all text-xs text-slate-600">
                          虚拟环境: {selectedProject.pythonVenvPath ?? "自动检测（.venv / venv / env / 系统 python）"}
                        </p>
                      ) : null}
                    </div>

                    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                      <ActionFeedbackButton
                        type="button"
                        size="sm"
                        disabled={selectedProjectRunning}
                        loadingLabel="启动中..."
                        successLabel="已触发"
                        errorLabel="启动失败"
                        onAction={async () => {
                          await startProject(selectedProject.path);
                        }}
                      >
                        启动
                      </ActionFeedbackButton>
                      <ActionFeedbackButton
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={!selectedProjectRunning}
                        loadingLabel="停止中..."
                        successLabel="已停止"
                        errorLabel="停止失败"
                        onAction={async () => {
                          await stopProject(selectedProject.id);
                        }}
                      >
                        停止
                      </ActionFeedbackButton>
                      <ActionFeedbackButton
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={!selectedProjectRunning}
                        loadingLabel="重启中..."
                        successLabel="已重启"
                        errorLabel="重启失败"
                        onAction={async () => {
                          await restartProject(selectedProject.id);
                        }}
                      >
                        重启
                      </ActionFeedbackButton>
                      <ActionFeedbackButton
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={selectedProjectRunning}
                        loadingLabel="检测中..."
                        successLabel="端口已更新"
                        errorLabel="检测失败"
                        onAction={async () => {
                          await recheckProjectPort(selectedProject);
                        }}
                      >
                        重检端口
                      </ActionFeedbackButton>
                      <ActionFeedbackButton
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!selectedCanStopPortProcess}
                        loadingLabel="停用中..."
                        successLabel="已停用"
                        errorLabel="停用失败"
                        onAction={async () => {
                          return stopProjectPortProcess(selectedProject);
                        }}
                      >
                        停用端口进程
                      </ActionFeedbackButton>
                      <ActionFeedbackButton
                        type="button"
                        size="sm"
                        variant="destructive"
                        loadingLabel="移除中..."
                        successLabel="已移除"
                        errorLabel="移除失败"
                        onAction={async () => {
                          await unregisterProject(selectedProject.id, selectedProject.name);
                        }}
                      >
                        移除
                      </ActionFeedbackButton>
                      {selectedProject.type === "python" ? (
                        <ActionFeedbackButton
                          type="button"
                          size="sm"
                          variant="outline"
                          loadingLabel="保存中..."
                          successLabel="已保存"
                          errorLabel="保存失败"
                          onAction={async () => {
                            return configurePythonVenv(selectedProject);
                          }}
                        >
                          设置虚拟环境
                        </ActionFeedbackButton>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <p className="rounded-md border border-slate-200/80 bg-slate-50/70 px-3 py-4 text-sm text-slate-500">
                    先从左侧列表选择一个项目，再进行操作和查看日志。
                  </p>
                )}

                <CustomScrollbar
                  ref={logViewRef}
                  onScroll={handleLogScroll}
                  className="h-[57vh] min-h-[330px] rounded-xl border border-slate-700 bg-slate-950 p-3"
                >
                  <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-emerald-100">
                    {logText || "暂无日志输出，先选择一个项目。"}
                  </pre>
                </CustomScrollbar>
              </CardContent>
            </Card>
          </section>

          <Card className="mb-4 border-slate-200/80 bg-white/65 shadow-md backdrop-blur-sm">
            <CardHeader className="pb-4">
              <CardTitle className="text-base text-slate-700">辅助功能区</CardTitle>
              <CardDescription className="text-slate-500">扫描目录、历史记录和命令维护。</CardDescription>
            </CardHeader>

            <CardContent className="space-y-4">
              <div className="grid gap-2 md:grid-cols-[minmax(320px,1fr)_130px_130px_130px]">
                <Input
                  id="workspacePath"
                  value={workspacePath}
                  onChange={(event) => setWorkspacePath(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      void scanWorkspace().catch(() => undefined);
                    }
                  }}
                  placeholder="输入工作区或项目路径，例如: D:\\code\\workspace\\my-app"
                />
                <ActionFeedbackButton
                  type="button"
                  loadingLabel="扫描中..."
                  successLabel="扫描完成"
                  errorLabel="扫描失败"
                  onAction={async () => {
                    await scanWorkspace();
                  }}
                >
                  扫描
                </ActionFeedbackButton>
                <ActionFeedbackButton
                  type="button"
                  variant="secondary"
                  loadingLabel="添加中..."
                  successLabel="已添加"
                  errorLabel="添加失败"
                  onAction={async () => {
                    await registerProject(workspacePath);
                  }}
                >
                  添加
                </ActionFeedbackButton>
                <ActionFeedbackButton
                  type="button"
                  variant="destructive"
                  disabled={suspectedInvalidProjects.length === 0}
                  loadingLabel="清理中..."
                  successLabel="已清理"
                  errorLabel="清理失败"
                  onAction={async () => {
                    return cleanupInvalidProjects();
                  }}
                >
                  清理误扫
                </ActionFeedbackButton>
              </div>

              <p className={cn("text-sm", scanMessage.error ? "text-red-700" : "text-slate-600")}>
                {scanMessage.text || "输入路径后可直接扫描或添加。"}
              </p>

              <details className="rounded-lg border border-slate-200/90 bg-white/70 px-3 py-2">
                <summary className="cursor-pointer list-none text-sm font-medium text-slate-700">
                  <span className="inline-flex items-center gap-2">
                    扫描历史
                    <Badge variant="outline" className="border-slate-300 bg-white/80 text-slate-600">
                      {scanHistory.length}
                    </Badge>
                  </span>
                </summary>

                <div className="mt-3 space-y-3">
                  <div className="flex items-center justify-end">
                    <ActionFeedbackButton
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={scanHistory.length === 0}
                      loadingLabel="清空中..."
                      successLabel="已清空"
                      errorLabel="清空失败"
                      onAction={async () => {
                        return clearHistory();
                      }}
                    >
                      清空
                    </ActionFeedbackButton>
                  </div>

                  {scanHistory.length === 0 ? (
                    <p className="text-sm text-slate-500">暂无历史记录。</p>
                  ) : (
                    <ScrollArea className="h-[184px] rounded-md border border-slate-200/80 bg-white/80 p-2">
                      <div className="space-y-2">
                        {scanHistory.map((item) => (
                          <div key={item.id} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
                            <Button
                              type="button"
                              variant="outline"
                              className="h-auto justify-between gap-3 px-3 py-2 text-left"
                              onClick={() => setWorkspacePath(item.workspacePath)}
                            >
                              <span className="break-all text-xs text-slate-700">{item.workspacePath}</span>
                              <span className="shrink-0 text-[11px] text-slate-500">
                                {new Date(item.scannedAt).toLocaleString()} | depth {item.depth} | {item.foundCount} 项
                              </span>
                            </Button>
                            <ActionFeedbackButton
                              type="button"
                              variant="destructive"
                              size="sm"
                              className="h-10"
                              loadingLabel="删除中..."
                              successLabel="已删除"
                              errorLabel="删除失败"
                              onAction={async () => {
                                await deleteHistoryItem(item.id);
                              }}
                            >
                              删除
                            </ActionFeedbackButton>
                          </div>
                        ))}
                      </div>
                    </ScrollArea>
                  )}
                </div>
              </details>

              <details className="rounded-lg border border-slate-200/90 bg-white/70 px-3 py-2">
                <summary className="cursor-pointer list-none text-sm font-medium text-slate-700">
                  <span className="inline-flex items-center gap-2">
                    常用命令维护
                    <Badge variant="outline" className="border-slate-300 bg-white/80 text-slate-600">
                      {commonCommands.length}
                    </Badge>
                  </span>
                </summary>

                <div className="mt-3 space-y-3">
                  <div className="grid gap-2 xl:grid-cols-[minmax(180px,1fr)_minmax(280px,1.6fr)_minmax(180px,1fr)_minmax(180px,1fr)_auto]">
                    <Input
                      value={cmdName}
                      onChange={(event) => setCmdName(event.target.value)}
                      placeholder="命令名称，例如：后端编译"
                    />
                    <Input
                      value={cmdLine}
                      onChange={(event) => setCmdLine(event.target.value)}
                      placeholder="命令内容，例如：mvn clean package -DskipTests"
                    />
                    <Input
                      value={cmdDesc}
                      onChange={(event) => setCmdDesc(event.target.value)}
                      placeholder="描述（可选）"
                    />
                    <Select
                      value={cmdProjectId || GLOBAL_PROJECT_VALUE}
                      onValueChange={(value) => setCmdProjectId(value === GLOBAL_PROJECT_VALUE ? "" : value)}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="绑定项目：全局" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={GLOBAL_PROJECT_VALUE}>绑定项目：全局</SelectItem>
                        {projects.map((project) => (
                          <SelectItem key={project.id} value={project.id}>
                            {project.name} ({project.id})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <ActionFeedbackButton
                      type="button"
                      loadingLabel="提交中..."
                      successLabel="已添加"
                      errorLabel="提交失败"
                      onAction={async () => {
                        await addCommonCommand();
                      }}
                    >
                      添加命令
                    </ActionFeedbackButton>
                  </div>

                  {commonCommands.length === 0 ? (
                    <p className="text-sm text-slate-500">暂无常用命令。</p>
                  ) : (
                    <ScrollArea className="h-[220px] rounded-md border border-slate-200/80 bg-white/80 p-2">
                      <div className="space-y-2">
                        {commonCommands.map((item) => (
                          <article
                            key={item.id}
                            className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 lg:flex-row lg:items-start lg:justify-between"
                          >
                            <div className="min-w-0 space-y-1">
                              <p className="text-sm font-semibold text-slate-800">{item.name}</p>
                              <p className="break-all text-xs text-slate-700">{item.commandLine}</p>
                              <p className="text-xs text-slate-500">
                                绑定: {item.projectId ? projectsById[item.projectId]?.name ?? item.projectId : "全局"} | 使用次数:{" "}
                                {item.useCount} | 最近更新: {new Date(item.updatedAt).toLocaleString()}
                              </p>
                              {item.description ? <p className="text-xs text-slate-600">{item.description}</p> : null}
                            </div>

                            <div className="flex flex-wrap gap-2">
                              <ActionFeedbackButton
                                type="button"
                                size="sm"
                                variant="secondary"
                                loadingLabel="标记中..."
                                successLabel="已标记"
                                errorLabel="标记失败"
                                onAction={async () => {
                                  await markCommonCommandUsed(item.id);
                                }}
                              >
                                已用
                              </ActionFeedbackButton>
                              <ActionFeedbackButton
                                type="button"
                                size="sm"
                                variant="secondary"
                                loadingLabel="保存中..."
                                successLabel="已更新"
                                errorLabel="更新失败"
                                onAction={async () => {
                                  return editCommonCommand(item);
                                }}
                              >
                                编辑
                              </ActionFeedbackButton>
                              <ActionFeedbackButton
                                type="button"
                                size="sm"
                                variant="destructive"
                                loadingLabel="删除中..."
                                successLabel="已删除"
                                errorLabel="删除失败"
                                onAction={async () => {
                                  return deleteCommonCommand(item.id, item.name);
                                }}
                              >
                                删除
                              </ActionFeedbackButton>
                            </div>
                          </article>
                        ))}
                      </div>
                    </ScrollArea>
                  )}
                </div>
              </details>
            </CardContent>
          </Card>
        </div>
      </CustomScrollbar>
      <FeedbackToastStack items={toastItems} onClose={removeToast} />
    </div>
  );
}

function SuperToolLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true" focusable="false">
      <rect x="8" y="8" width="48" height="48" rx="13" fill="none" stroke="currentColor" strokeWidth="4.5" />
      <path
        d="M23 23h18a6 6 0 1 1 0 12H31a6 6 0 1 0 0 12h10"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="4.5"
      />
    </svg>
  );
}

function isTauriDesktopEnvironment(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function runtimeStatusBadgeClass(status: RuntimeStatus): string {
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

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const scaled = value / Math.pow(1024, index);
  const fixed = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
  return `${scaled.toFixed(fixed)} ${units[index]}`;
}

function formatDuration(seconds: number): string {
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

function describePublicIpRoute(route?: PublicIpRouteInfo): string {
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

async function copyText(rawValue: string): Promise<void> {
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

function buildPortProcessConfirmDescription(port: number, processes: PortProcessInfo[]): string {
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

function buildScanConfirmDescription(workspacePath: string): string {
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

function buildCleanupInvalidProjectsConfirmDescription(projects: RuntimeProject[]): string {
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

function isNodeModulesProjectPath(projectPath: string): boolean {
  return /[\\/]+node_modules(?:[\\/]|$)/i.test(projectPath.trim());
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength - 3)}...`;
}

function subscribeToProjectLogs(socket: WebSocket | null, projectId: string): void {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    return;
  }

  socket.send(
    JSON.stringify({
      type: "subscribe",
      projectId
    })
  );
}

async function loadLogs(projectId: string, setLogText: (value: string) => void): Promise<void> {
  const logs = await requestJson<LogEvent[]>(`/api/projects/${projectId}/logs?lines=300`);
  setLogText(
    logs
      .map((line) => `[${line.stream}] ${line.line}`)
      .join("\n")
  );
}

async function loadScanHistory(
  setScanHistory: (value: ScanHistoryEntry[]) => void,
  limit = 10
): Promise<void> {
  const history = await requestJson<ScanHistoryEntry[]>(`/api/scans/history?limit=${limit}`);
  setScanHistory(history);
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers ?? {});
  headers.set("content-type", "application/json");

  const response = await fetch(url, {
    ...init,
    headers
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `Request failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

function normalizeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
