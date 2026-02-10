import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type RuntimeStatus = "stopped" | "starting" | "running" | "error";
type HealthStatus = "unknown" | "healthy" | "unhealthy";
type StreamKind = "stdout" | "stderr";

interface RuntimeProject {
  id: string;
  name: string;
  path: string;
  type: "java" | "vue" | "react";
  status?: RuntimeStatus;
  port?: number;
  desiredPort?: number;
  portAutoAdjusted?: boolean;
  healthStatus?: HealthStatus;
  healthCheckUrl?: string;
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

const INITIAL_MESSAGE: ScanMessage = { text: "" };

export function App() {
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
  const [logText, setLogText] = useState("");

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const selectedProjectIdRef = useRef<string | null>(null);
  const logViewRef = useRef<HTMLPreElement>(null);

  const projects = useMemo(() => {
    return Object.values(projectsById).sort((a, b) => a.name.localeCompare(b.name));
  }, [projectsById]);

  const selectedProject = useMemo(() => {
    if (!selectedProjectId) {
      return null;
    }
    return projectsById[selectedProjectId] ?? null;
  }, [projectsById, selectedProjectId]);

  useEffect(() => {
    selectedProjectIdRef.current = selectedProjectId;
  }, [selectedProjectId]);

  useEffect(() => {
    if (logViewRef.current) {
      logViewRef.current.scrollTop = logViewRef.current.scrollHeight;
    }
  }, [logText]);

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

  const refreshStatuses = useCallback(async () => {
    try {
      const statuses = await requestJson<RuntimeProject[]>("/api/projects/status");
      mergeProjects(statuses);
      if (selectedProjectIdRef.current) {
        await loadLogs(selectedProjectIdRef.current, setLogText);
      }
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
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

  const startProject = useCallback(async (projectPath: string) => {
    try {
      await requestJson<RuntimeProject>("/api/projects/start", {
        method: "POST",
        body: JSON.stringify({ path: projectPath })
      });
      await refreshStatuses();
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
    }
  }, [refreshStatuses]);

  const registerProject = useCallback(async (projectPath: string) => {
    const trimmedPath = projectPath.trim();
    if (!trimmedPath) {
      setScanMessage({ text: "请先输入项目路径。", error: true });
      return;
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
    }
  }, [mergeProjects]);

  const stopProject = useCallback(async (projectId: string) => {
    try {
      await requestJson<RuntimeProject>(`/api/projects/${projectId}/stop`, {
        method: "POST"
      });
      await refreshStatuses();
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
    }
  }, [refreshStatuses]);

  const restartProject = useCallback(async (projectId: string) => {
    try {
      await requestJson<RuntimeProject>(`/api/projects/${projectId}/restart`, {
        method: "POST"
      });
      await refreshStatuses();
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
    }
  }, [refreshStatuses]);

  const unregisterProject = useCallback(async (projectId: string, projectName: string) => {
    const confirmed = window.confirm(`确认移除项目「${projectName}」？\n仅从工具列表移除，不会删除源码文件。`);
    if (!confirmed) {
      return;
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
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
    }
  }, []);

  const checkHealth = useCallback(async (projectId: string) => {
    try {
      const runtime = await requestJson<RuntimeProject>(`/api/projects/${projectId}/health`);
      mergeProjects([runtime]);
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
    }
  }, [mergeProjects]);

  const scanWorkspace = useCallback(async () => {
    const trimmedPath = workspacePath.trim();
    if (!trimmedPath) {
      setScanMessage({ text: "请先输入工作区路径。", error: true });
      return;
    }

    setScanMessage({ text: "扫描中..." });
    try {
      const projects = await requestJson<RuntimeProject[]>(
        `/api/projects/scan?path=${encodeURIComponent(trimmedPath)}&depth=4`
      );
      mergeProjects(projects);
      setScanMessage({ text: `找到 ${projects.length} 个可管理项目。` });
      await loadScanHistory(setScanHistory);
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
    }
  }, [mergeProjects, workspacePath]);

  const deleteHistoryItem = useCallback(async (id: number) => {
    try {
      await requestJson<{ deleted: boolean }>(`/api/scans/history/${id}`, {
        method: "DELETE"
      });
      await loadScanHistory(setScanHistory);
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
    }
  }, []);

  const clearHistory = useCallback(async () => {
    if (!window.confirm("确认清空全部扫描历史？")) {
      return;
    }

    try {
      await requestJson<{ removed: number }>("/api/scans/history", {
        method: "DELETE"
      });
      await loadScanHistory(setScanHistory);
      setScanMessage({ text: "扫描历史已清空。" });
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
    }
  }, []);

  const addCommonCommand = useCallback(async () => {
    const name = cmdName.trim();
    const commandLine = cmdLine.trim();
    if (!name || !commandLine) {
      setScanMessage({ text: "常用命令名称和命令内容不能为空。", error: true });
      return;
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
    }
  }, [cmdDesc, cmdLine, cmdName, cmdProjectId, refreshCommonCommands]);

  const deleteCommonCommand = useCallback(async (id: number, name: string) => {
    if (!window.confirm(`确认删除常用命令「${name}」？`)) {
      return;
    }

    try {
      await requestJson<{ deleted: boolean }>(`/api/commands/${id}`, {
        method: "DELETE"
      });
      await refreshCommonCommands();
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
    }
  }, [refreshCommonCommands]);

  const editCommonCommand = useCallback(async (item: CommonCommand) => {
    const nextName = window.prompt("命令名称", item.name);
    if (nextName === null) {
      return;
    }
    const nextCmd = window.prompt("命令内容", item.commandLine);
    if (nextCmd === null) {
      return;
    }
    const nextDesc = window.prompt("描述（可留空）", item.description ?? "");
    if (nextDesc === null) {
      return;
    }

    try {
      await requestJson<CommonCommand>(`/api/commands/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: nextName,
          commandLine: nextCmd,
          description: nextDesc || null
        })
      });
      await refreshCommonCommands();
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
    }
  }, [refreshCommonCommands]);

  const markCommonCommandUsed = useCallback(async (id: number) => {
    try {
      await requestJson<CommonCommand>(`/api/commands/${id}/use`, {
        method: "POST"
      });
      await refreshCommonCommands();
    } catch (error) {
      setScanMessage({ text: normalizeError(error), error: true });
    }
  }, [refreshCommonCommands]);

  const selectProject = useCallback(async (project: RuntimeProject) => {
    setSelectedProjectId(project.id);
    await loadLogs(project.id, setLogText);
    subscribeToProjectLogs(wsRef.current, project.id);
  }, []);

  useEffect(() => {
    void refreshStatuses();
    void loadScanHistory(setScanHistory);
    void refreshCommonCommands();
  }, [refreshStatuses, refreshCommonCommands]);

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
    ? `${selectedProject.name} (${selectedProject.id}) | health: ${selectedProject.healthStatus ?? "unknown"}`
    : "未选择项目";

  return (
    <>
      <div className="bg-glow bg-glow-a" />
      <div className="bg-glow bg-glow-b" />

      <main className="shell">
        <header className="topbar">
          <div>
            <h1>Super Tool</h1>
            <p>Java / Vue / React 项目统一启停面板</p>
          </div>
          <div className="pill-row">
            <span className="pill">React 19 + Vite 7</span>
            <span className="pill">WebSocket Logs</span>
          </div>
        </header>

        <section className="workspace-panel">
          <label htmlFor="workspacePath">工作区/项目路径</label>
          <div className="workspace-actions">
            <input
              id="workspacePath"
              value={workspacePath}
              onChange={(event) => setWorkspacePath(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  void scanWorkspace();
                }
              }}
              placeholder="例如: D:\\code\\workspace 或 D:\\code\\workspace\\my-app"
            />
            <button type="button" onClick={() => void scanWorkspace()}>扫描项目</button>
            <button type="button" className="secondary" onClick={() => void registerProject(workspacePath)}>
              精确添加
            </button>
          </div>
          <p className="subtle" style={{ color: scanMessage.error ? "#b3261e" : "#708289" }}>
            {scanMessage.text}
          </p>
          <div className="scan-history">
            <div className="scan-history-head">
              <div className="scan-history-title">扫描历史</div>
              <button
                type="button"
                className="secondary scan-history-clear"
                onClick={() => void clearHistory()}
                disabled={scanHistory.length === 0}
              >
                清空
              </button>
            </div>
            {scanHistory.length === 0 ? (
              <p className="subtle">暂无历史记录。</p>
            ) : (
              <div className="scan-history-list">
                {scanHistory.map((item) => (
                  <div key={item.id} className="scan-history-item">
                    <button
                      type="button"
                      className="scan-history-item-main"
                      onClick={() => setWorkspacePath(item.workspacePath)}
                    >
                      <span>{item.workspacePath}</span>
                      <span>{new Date(item.scannedAt).toLocaleString()} | depth {item.depth} | {item.foundCount} 项</span>
                    </button>
                    <button
                      type="button"
                      className="scan-history-item-delete"
                      onClick={() => void deleteHistoryItem(item.id)}
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="common-commands">
            <div className="scan-history-title">常用命令维护</div>
            <div className="common-command-form">
              <input
                value={cmdName}
                onChange={(event) => setCmdName(event.target.value)}
                placeholder="命令名称，例如：后端编译"
              />
              <input
                value={cmdLine}
                onChange={(event) => setCmdLine(event.target.value)}
                placeholder="命令内容，例如：mvn clean package -DskipTests"
              />
              <input
                value={cmdDesc}
                onChange={(event) => setCmdDesc(event.target.value)}
                placeholder="描述（可选）"
              />
              <select value={cmdProjectId} onChange={(event) => setCmdProjectId(event.target.value)}>
                <option value="">绑定项目：全局</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name} ({project.id})
                  </option>
                ))}
              </select>
              <button type="button" onClick={() => void addCommonCommand()}>添加命令</button>
            </div>

            {commonCommands.length === 0 ? (
              <p className="subtle">暂无常用命令。</p>
            ) : (
              <div className="common-command-list">
                {commonCommands.map((item) => (
                  <div key={item.id} className="common-command-item">
                    <div>
                      <div className="common-command-title">{item.name}</div>
                      <div className="project-path">{item.commandLine}</div>
                      <div className="project-path">
                        绑定: {item.projectId ? (projectsById[item.projectId]?.name ?? item.projectId) : "全局"} |
                        {" "}使用次数: {item.useCount} |
                        {" "}最近更新: {new Date(item.updatedAt).toLocaleString()}
                      </div>
                      {item.description ? (
                        <div className="project-path">{item.description}</div>
                      ) : null}
                    </div>
                    <div className="common-command-actions">
                      <button type="button" className="secondary" onClick={() => void markCommonCommandUsed(item.id)}>已用</button>
                      <button type="button" className="secondary" onClick={() => void editCommonCommand(item)}>编辑</button>
                      <button type="button" className="btn-remove" onClick={() => void deleteCommonCommand(item.id, item.name)}>删除</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="layout">
          <article className="card">
            <div className="card-title-row">
              <h2>项目列表</h2>
              <button type="button" className="secondary" onClick={() => void refreshStatuses()}>
                刷新状态
              </button>
            </div>

            <div className="project-list">
              {projects.length === 0 ? (
                <p className="subtle">还没有项目。先输入工作区路径并扫描。</p>
              ) : (
                projects.map((project) => {
                  const status = project.status ?? "stopped";
                  const healthStatus = project.healthStatus ?? "unknown";
                  const isRunning = status === "running" || status === "starting";
                  const desiredPort = project.desiredPort ? String(project.desiredPort) : "--";
                  const adjusted = project.portAutoAdjusted
                    ? ` (自动避让 ${desiredPort} -> ${project.port ?? "--"})`
                    : "";

                  return (
                    <section
                      key={project.id}
                      className={`project-item ${project.id === selectedProjectId ? "active" : ""}`}
                      onClick={() => void selectProject(project)}
                    >
                      <div className="project-meta">
                        <div>
                          <div className="project-name">{project.name}</div>
                          <div className="project-path">{project.path}</div>
                        </div>
                        <span className={`status ${status}`}>{status}</span>
                      </div>
                      <div className="project-path">
                        类型: {project.type} | 端口: {project.port ? `:${project.port}` : "--"}
                        {adjusted}
                      </div>
                      <div className="project-path">
                        健康: <span className={`health ${healthStatus}`}>{healthStatus}</span>
                      </div>
                      <div className="project-path health-url">
                        URL:
                        {" "}
                        {project.healthCheckUrl ? (
                          <a href={project.healthCheckUrl} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>
                            {project.healthCheckUrl}
                          </a>
                        ) : (
                          "--"
                        )}
                      </div>
                      <div className="project-actions">
                        <button
                          type="button"
                          className="btn-start"
                          disabled={isRunning}
                          onClick={(event) => {
                            event.stopPropagation();
                            void startProject(project.path);
                          }}
                        >
                          启动
                        </button>
                        <button
                          type="button"
                          className="btn-stop"
                          disabled={!isRunning}
                          onClick={(event) => {
                            event.stopPropagation();
                            void stopProject(project.id);
                          }}
                        >
                          停止
                        </button>
                        <button
                          type="button"
                          className="btn-restart"
                          disabled={!isRunning}
                          onClick={(event) => {
                            event.stopPropagation();
                            void restartProject(project.id);
                          }}
                        >
                          重启
                        </button>
                        <button
                          type="button"
                          className="btn-health secondary"
                          disabled={!project.port}
                          onClick={(event) => {
                            event.stopPropagation();
                            void checkHealth(project.id);
                          }}
                        >
                          探活
                        </button>
                        <button
                          type="button"
                          className="btn-remove"
                          onClick={(event) => {
                            event.stopPropagation();
                            void unregisterProject(project.id, project.name);
                          }}
                        >
                          移除
                        </button>
                      </div>
                    </section>
                  );
                })
              )}
            </div>
          </article>

          <article className="card">
            <div className="card-title-row">
              <h2>实时日志</h2>
              <span className="subtle">{currentProjectLabel}</span>
            </div>
            <pre ref={logViewRef} className="log-view">{logText}</pre>
          </article>
        </section>
      </main>
    </>
  );
}

function subscribeToProjectLogs(socket: WebSocket | null, projectId: string): void {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    return;
  }

  socket.send(JSON.stringify({
    type: "subscribe",
    projectId
  }));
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
