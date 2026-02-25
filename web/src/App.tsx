import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Maximize2, Minimize2, Minus, X } from "lucide-react";

import { ActivityBar } from "@/components/activity-bar";
import { FeedbackToastStack, type FeedbackToastItem, type FeedbackToastTone } from "@/components/feedback-toast-stack";
import { LogPanel } from "@/components/log-panel";
import { useModal } from "@/components/modal-provider";
import { ProjectDetail } from "@/components/project-detail";
import { SidebarCommandsView } from "@/components/sidebar-commands";
import { SidebarProjectsView } from "@/components/sidebar-projects";
import { SidebarScanView } from "@/components/sidebar-scan";
import { SidebarSystemView } from "@/components/sidebar-system";
import { StatusBar } from "@/components/status-bar";
import { SuperToolLogo } from "@/components/super-tool-logo";
import { Badge } from "@/components/ui/badge";
import {
  loadLogs,
  loadScanHistory,
  normalizeError,
  requestJson,
  subscribeToProjectLogs
} from "@/lib/api";
import {
  buildCleanupInvalidProjectsConfirmDescription,
  buildPortProcessConfirmDescription,
  buildScanConfirmDescription,
  isNodeModulesProjectPath,
  isTauriDesktopEnvironment
} from "@/lib/helpers";
import { cn } from "@/lib/utils";
import type {
  CleanupInvalidProjectsResult,
  CommonCommand,
  InspectPortProcessResult,
  LogEvent,
  ProjectStatusFilter,
  RuntimeProject,
  ScanHistoryEntry,
  ScanMessage,
  SidebarView,
  StopPortProcessResult,
  SystemStatusPayload,
  WsPayload
} from "@/types";
import {
  PROJECT_LIST_OVERSCAN,
  PROJECT_ROW_HEIGHT,
  TOAST_KEEP_MS,
  TOAST_MAX
} from "@/types";

const INITIAL_MESSAGE: ScanMessage = { text: "" };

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
  const [activeView, setActiveView] = useState<SidebarView>("projects");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);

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
        const error = new Error("当前项目尚未识别到端口，请先执行「重检端口」。");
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

  const handleViewChange = useCallback((view: SidebarView) => {
    if (activeView === view && !sidebarCollapsed) {
      setSidebarCollapsed(true);
    } else {
      setActiveView(view);
      setSidebarCollapsed(false);
    }
  }, [activeView, sidebarCollapsed]);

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
        setWsConnected(true);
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
        setWsConnected(false);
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

  const selectedProjectStatus = selectedProject?.status ?? "stopped";
  const selectedProjectRunning = selectedProjectStatus === "running" || selectedProjectStatus === "starting";
  const selectedCanStopPortProcess = selectedProject
    ? !selectedProjectRunning && Boolean(selectedProject.port ?? selectedProject.desiredPort)
    : false;

  const sidebarContent = (() => {
    switch (activeView) {
      case "projects":
        return (
          <SidebarProjectsView
            projects={projects}
            filteredProjects={filteredProjects}
            virtualizedProjects={virtualizedProjects}
            projectListTotalHeight={projectListTotalHeight}
            projectListOffsetY={projectListOffsetY}
            projectKeyword={projectKeyword}
            setProjectKeyword={setProjectKeyword}
            projectStatusFilter={projectStatusFilter}
            setProjectStatusFilter={setProjectStatusFilter}
            projectTypeFilter={projectTypeFilter}
            setProjectTypeFilter={setProjectTypeFilter}
            projectTypeOptions={projectTypeOptions}
            showIssueOnly={showIssueOnly}
            setShowIssueOnly={setShowIssueOnly}
            selectedProjectId={selectedProjectId}
            projectListRef={projectListRef}
            setProjectListScrollTop={setProjectListScrollTop}
            onSelectProject={(project) => void selectProject(project)}
            onRefreshStatuses={refreshStatuses}
          />
        );
      case "scan":
        return (
          <SidebarScanView
            workspacePath={workspacePath}
            setWorkspacePath={setWorkspacePath}
            scanMessage={scanMessage}
            scanHistory={scanHistory}
            suspectedInvalidProjects={suspectedInvalidProjects}
            onScan={scanWorkspace}
            onRegister={registerProject}
            onCleanup={cleanupInvalidProjects}
            onDeleteHistoryItem={deleteHistoryItem}
            onClearHistory={clearHistory}
          />
        );
      case "commands":
        return (
          <SidebarCommandsView
            commonCommands={commonCommands}
            projects={projects}
            projectsById={projectsById}
            cmdName={cmdName}
            setCmdName={setCmdName}
            cmdLine={cmdLine}
            setCmdLine={setCmdLine}
            cmdDesc={cmdDesc}
            setCmdDesc={setCmdDesc}
            cmdProjectId={cmdProjectId}
            setCmdProjectId={setCmdProjectId}
            onAdd={addCommonCommand}
            onDelete={deleteCommonCommand}
            onEdit={editCommonCommand}
            onMarkUsed={markCommonCommandUsed}
          />
        );
      case "system":
        return (
          <SidebarSystemView
            systemStatus={systemStatus}
            systemStatusError={systemStatusError}
            onRefreshSystemStatus={refreshSystemStatus}
          />
        );
    }
  })();

  return (
    <div className="relative flex h-[100dvh] min-h-[100dvh] flex-col overflow-hidden">
      {/* Title Bar */}
      <header className="z-40 flex h-12 shrink-0 items-center justify-between border-b border-slate-200 bg-white/95 px-3">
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
      </header>

      {/* Main Body: Activity Bar + Sidebar + Content */}
      <div className="flex min-h-0 flex-1">
        {/* Activity Bar */}
        <ActivityBar
          activeView={activeView}
          sidebarCollapsed={sidebarCollapsed}
          onViewChange={handleViewChange}
        />

        {/* Sidebar */}
        <aside
          className={cn(
            "shrink-0 overflow-hidden border-r border-slate-200 bg-white/95 transition-[width] duration-200",
            sidebarCollapsed ? "w-0 border-r-0" : "w-[280px]"
          )}
        >
          <div className="h-full w-[280px]">
            {sidebarContent}
          </div>
        </aside>

        {/* Main Content + Bottom Panel */}
        <main className="flex min-w-0 flex-1 flex-col bg-slate-50/80">
          {/* Project Detail Area (60%) */}
          <div className="min-h-0 flex-[6]">
            <ProjectDetail
              selectedProject={selectedProject}
              selectedProjectStatus={selectedProjectStatus}
              selectedProjectRunning={selectedProjectRunning}
              selectedCanStopPortProcess={selectedCanStopPortProcess}
              onStart={startProject}
              onStop={stopProject}
              onRestart={restartProject}
              onRecheckPort={recheckProjectPort}
              onStopPortProcess={stopProjectPortProcess}
              onUnregister={unregisterProject}
              onConfigureVenv={configurePythonVenv}
            />
          </div>

          {/* Bottom Panel - Log Viewer (40%) */}
          <div className="min-h-[160px] flex-[4]">
            <LogPanel
              logText={logText}
              logViewRef={logViewRef}
              onLogScroll={handleLogScroll}
              selectedProject={selectedProject}
            />
          </div>
        </main>
      </div>

      {/* Status Bar */}
      <StatusBar
        projects={projects}
        runningProjectCount={runningProjectCount}
        selectedProject={selectedProject}
        wsConnected={wsConnected}
        systemStatus={systemStatus}
      />

      <FeedbackToastStack items={toastItems} onClose={removeToast} />
    </div>
  );
}
