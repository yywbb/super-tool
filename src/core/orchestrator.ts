import { EventEmitter } from "node:events";

import { AdapterManager } from "./adapter-manager.js";
import { probeHealth } from "./health-checker.js";
import { LogBus } from "./log-bus.js";
import { PidFileStore } from "./pid-file-store.js";
import { resolveAvailablePort } from "./port-resolver.js";
import { inspectFileLockingProcesses, inspectListeningProcessesByPort, isPidAlive, stopProcessesByPort } from "./process-utils.js";
import { ProcessSupervisor } from "./process-supervisor.js";
import { ProjectDetector } from "./project-detector.js";
import { StateStore } from "./state-store.js";
import {
  CommonCommand,
  InspectFileLockResult,
  InspectPortProcessResult,
  LogEvent,
  ProjectInfo,
  RuntimeProject,
  ScanHistoryEntry,
  StartSpec,
  StatusEvent,
  StopPortProcessResult
} from "./types.js";
import { normalizeProjectPath } from "./utils.js";
import { resolveConfiguredPythonVenvPath, resolvePythonInterpreterFromConfiguredVenv } from "./python-venv-resolver.js";
import { ProjectAdapter } from "./adapters/base.js";
import { ProjectRecognizer } from "./recognizers/base.js";

const HEALTH_POLL_MS = 10000;
const HEALTH_CHECK_ENABLED = parseHealthCheckEnabled(process.env.SUPER_TOOL_HEALTH_CHECK);

interface PreparedStart {
  startSpec: StartSpec;
  desiredPort?: number;
  selectedPort?: number;
  autoAdjusted?: boolean;
}

export class Orchestrator extends EventEmitter {
  private readonly detector = new ProjectDetector();
  private readonly adapters = new AdapterManager();
  private readonly logBus = new LogBus();
  private readonly supervisor = new ProcessSupervisor();
  private readonly store: StateStore;
  private readonly pidStore: PidFileStore;
  private readonly healthIntervals = new Map<string, NodeJS.Timeout>();

  constructor(rootPath: string) {
    super();
    this.store = new StateStore(rootPath);
    this.pidStore = new PidFileStore(rootPath);
    this.wireEvents();
  }

  registerAdapter(adapter: ProjectAdapter): void {
    this.adapters.register(adapter);
  }

  registerRecognizer(recognizer: ProjectRecognizer): void {
    this.detector.register(recognizer);
  }

  async init(): Promise<void> {
    await this.store.init();
    await this.pidStore.init();
    await this.refreshStatuses();
  }

  async scanProjects(rootPath: string, maxDepth = 3) {
    const absoluteRoot = normalizeProjectPath(rootPath);
    const projects = await this.detector.scanProjects(absoluteRoot, maxDepth);
    const enriched = await Promise.all(
      projects.map(async (project) => this.enrichProjectWithDesiredPort(project))
    );
    await this.store.saveScanHistory(absoluteRoot, maxDepth, enriched);
    return enriched;
  }

  listStatuses(): RuntimeProject[] {
    return this.store.list();
  }

  async refreshStatuses(): Promise<RuntimeProject[]> {
    const projects = this.store.list();
    await Promise.all(
      projects.map(async (project) => this.reconcileProjectStatus(project))
    );
    return this.store.list();
  }

  getProject(projectId: string): RuntimeProject | undefined {
    return this.store.get(projectId);
  }

  listScanHistory(limit = 20): ScanHistoryEntry[] {
    return this.store.listScanHistory(limit);
  }

  listCommonCommands(projectId?: string): CommonCommand[] {
    return this.store.listCommonCommands(projectId);
  }

  async createCommonCommand(input: {
    name: string;
    commandLine: string;
    projectId?: string;
    description?: string;
  }): Promise<CommonCommand> {
    const name = input.name.trim();
    const commandLine = input.commandLine.trim();
    if (!name) {
      throw new Error("command name is required");
    }
    if (!commandLine) {
      throw new Error("command line is required");
    }

    if (input.projectId && !this.store.get(input.projectId)) {
      throw new Error(`project ${input.projectId} not found`);
    }

    return this.store.createCommonCommand({
      name,
      commandLine,
      projectId: input.projectId,
      description: input.description?.trim() || undefined
    });
  }

  async updateCommonCommand(
    id: number,
    patch: Partial<{
      name: string;
      commandLine: string;
      projectId: string | null;
      description: string | null;
    }>
  ): Promise<CommonCommand | undefined> {
    const normalizedName = patch.name?.trim();
    const normalizedCommandLine = patch.commandLine?.trim();
    if (patch.name !== undefined && !normalizedName) {
      throw new Error("command name cannot be empty");
    }
    if (patch.commandLine !== undefined && !normalizedCommandLine) {
      throw new Error("command line cannot be empty");
    }

    if (patch.projectId && !this.store.get(patch.projectId)) {
      throw new Error(`project ${patch.projectId} not found`);
    }

    return this.store.updateCommonCommand(id, {
      name: normalizedName,
      commandLine: normalizedCommandLine,
      projectId: patch.projectId,
      description: patch.description
    });
  }

  async useCommonCommand(id: number): Promise<CommonCommand | undefined> {
    return this.store.updateCommonCommand(id, {
      lastUsedAt: new Date().toISOString(),
      incrementUseCount: true
    });
  }

  async deleteCommonCommand(id: number): Promise<boolean> {
    return this.store.deleteCommonCommand(id);
  }

  async deleteScanHistory(historyId: number): Promise<boolean> {
    return this.store.deleteScanHistoryById(historyId);
  }

  async clearScanHistory(workspacePath?: string): Promise<number> {
    const normalized = workspacePath ? normalizeProjectPath(workspacePath) : undefined;
    return this.store.clearScanHistory(normalized);
  }

  async setProjectPythonVenv(projectId: string, venvPath?: string | null): Promise<RuntimeProject> {
    const current = this.store.get(projectId);
    if (!current) {
      throw new Error(`Project ${projectId} not found`);
    }
    if (current.type !== "python") {
      throw new Error(`Project ${projectId} is not a python project`);
    }

    const normalizedInput = typeof venvPath === "string" ? venvPath.trim() : "";
    if (!normalizedInput) {
      const cleared: RuntimeProject = {
        ...current,
        pythonVenvPath: undefined
      };
      await this.store.upsert(cleared);
      this.emit("status", cleared);
      return cleared;
    }

    const resolvedVenvPath = resolveConfiguredPythonVenvPath(current.path, normalizedInput);
    const interpreter = await resolvePythonInterpreterFromConfiguredVenv(current.path, normalizedInput);
    if (!interpreter) {
      throw new Error(`Invalid python venv path: ${resolvedVenvPath}`);
    }

    const next: RuntimeProject = {
      ...current,
      pythonVenvPath: resolvedVenvPath
    };
    await this.store.upsert(next);
    this.emit("status", next);
    return next;
  }

  async cleanupInvalidProjects(): Promise<{
    matched: number;
    removed: number;
    stopped: number;
    removedIds: string[];
    failed: Array<{ id: string; name: string; error: string }>;
  }> {
    const candidates = this.store.list().filter((project) => isNodeModulesProjectPath(project.path));
    const result: {
      matched: number;
      removed: number;
      stopped: number;
      removedIds: string[];
      failed: Array<{ id: string; name: string; error: string }>;
    } = {
      matched: candidates.length,
      removed: 0,
      stopped: 0,
      removedIds: [],
      failed: []
    };

    for (const project of candidates) {
      const wasRunning = project.status === "running" || project.status === "starting";
      try {
        const removed = await this.unregisterProject(project.id);
        if (!removed) {
          result.failed.push({
            id: project.id,
            name: project.name,
            error: "project not found"
          });
          continue;
        }

        result.removed += 1;
        if (wasRunning) {
          result.stopped += 1;
        }
        result.removedIds.push(project.id);
      } catch (error) {
        result.failed.push({
          id: project.id,
          name: project.name,
          error: normalizeError(error)
        });
      }
    }

    return result;
  }

  async registerProject(projectPath: string): Promise<RuntimeProject> {
    const absolutePath = normalizeProjectPath(projectPath);
    const existing = this.store.findByPath(absolutePath);
    if (existing) {
      return existing;
    }

    const detected = await this.detector.detectProject(absolutePath);
    if (!detected) {
      throw new Error(`Could not detect project type at ${absolutePath}`);
    }

    const runtime: RuntimeProject = {
      ...detected,
      desiredPort: await this.resolveDesiredPort(detected),
      status: "stopped",
      healthStatus: "unknown",
      stoppedAt: new Date().toISOString()
    };
    await this.store.upsert(runtime);
    return runtime;
  }

  async unregisterProject(projectId: string): Promise<boolean> {
    const current = this.store.get(projectId);
    if (!current) {
      return false;
    }

    if (current.status === "running" || current.status === "starting") {
      await this.stopProject(projectId);
    }

    await this.store.remove(projectId);
    await this.pidStore.remove(projectId);
    return true;
  }

  async startProject(projectPath: string): Promise<RuntimeProject> {
    const absolutePath = normalizeProjectPath(projectPath);
    const existing = this.store.findByPath(absolutePath);
    if (existing && (existing.status === "running" || existing.status === "starting")) {
      await this.reconcileProjectStatus(existing);
      const refreshed = this.store.get(existing.id);
      if (refreshed && (refreshed.status === "running" || refreshed.status === "starting")) {
        return refreshed;
      }
    }

    const detected = await this.detector.detectProject(absolutePath);
    if (!detected) {
      throw new Error(`Could not detect project type at ${absolutePath}`);
    }

    const adapter = this.adapters.resolve(detected);
    const preflight = await adapter.checkPreflight(detected);
    if (!preflight.ok) {
      throw new Error(`Preflight failed: missing ${preflight.missing.join(", ")}`);
    }
    const rawStartSpec = await adapter.buildStartSpec(detected);
    const prepared = await this.prepareStart(rawStartSpec);

    const runtime: RuntimeProject = {
      ...detected,
      pythonVenvPath: existing?.pythonVenvPath,
      status: "starting",
      port: prepared.selectedPort,
      desiredPort: prepared.desiredPort,
      portAutoAdjusted: prepared.autoAdjusted,
      startedAt: new Date().toISOString(),
      stoppedAt: undefined,
      lastExitCode: undefined,
      lastError: undefined,
      healthStatus: "unknown",
      healthCheckUrl: this.buildHealthCheckUrl(prepared.selectedPort, prepared.startSpec.healthPaths),
      healthCheckedAt: undefined,
      healthError: undefined,
      startSpec: prepared.startSpec
    };

    await this.store.upsert(runtime);
    await this.pidStore.remove(detected.id);
    this.supervisor.start(detected.id, prepared.startSpec);
    return runtime;
  }

  async stopProject(projectId: string): Promise<RuntimeProject> {
    const current = this.store.get(projectId);
    if (!current) {
      throw new Error(`Project ${projectId} not found`);
    }

    const stoppedInMemory = await this.supervisor.stop(projectId);
    if (!stoppedInMemory && current.pid) {
      await this.supervisor.stopPid(current.pid);
    }
    this.clearHealthInterval(projectId);
    await this.pidStore.remove(projectId);
    const next: RuntimeProject = {
      ...current,
      status: "stopped",
      pid: undefined,
      stoppedAt: new Date().toISOString(),
      healthStatus: "unknown"
    };
    await this.store.upsert(next);
    this.emit("status", next);
    return next;
  }

  async restartProject(projectId: string): Promise<RuntimeProject> {
    const current = this.store.get(projectId);
    if (!current) {
      throw new Error(`Project ${projectId} not found`);
    }

    if (current.status === "running" || current.status === "starting") {
      await this.stopProject(projectId);
    }

    const detected = await this.detector.detectProject(current.path);
    if (!detected) {
      throw new Error(`Could not redetect project at ${current.path}`);
    }

    const adapter = this.adapters.resolve(detected);
    const preflight = await adapter.checkPreflight(detected);
    if (!preflight.ok) {
      throw new Error(`Preflight failed: missing ${preflight.missing.join(", ")}`);
    }
    const rawStartSpec = await adapter.buildStartSpec(detected);
    const prepared = await this.prepareStart(rawStartSpec);

    const next: RuntimeProject = {
      ...current,
      ...detected,
      status: "starting",
      port: prepared.selectedPort,
      desiredPort: prepared.desiredPort,
      portAutoAdjusted: prepared.autoAdjusted,
      startedAt: new Date().toISOString(),
      stoppedAt: undefined,
      lastError: undefined,
      lastExitCode: undefined,
      healthStatus: "unknown",
      healthCheckUrl: this.buildHealthCheckUrl(prepared.selectedPort, prepared.startSpec.healthPaths),
      healthCheckedAt: undefined,
      healthError: undefined,
      startSpec: prepared.startSpec
    };

    await this.store.upsert(next);
    await this.pidStore.remove(projectId);
    this.supervisor.start(projectId, prepared.startSpec);
    return next;
  }

  async recheckProjectPort(projectPath: string): Promise<RuntimeProject> {
    const absolutePath = normalizeProjectPath(projectPath);
    const found = this.store.findByPath(absolutePath);
    if (found && (found.status === "running" || found.status === "starting")) {
      await this.reconcileProjectStatus(found);
      const refreshed = this.store.get(found.id);
      if (refreshed && (refreshed.status === "running" || refreshed.status === "starting")) {
        throw new Error(`Project ${refreshed.id} is running. Use restart to re-check port occupancy.`);
      }
    }
    const existing = this.store.findByPath(absolutePath);

    const detected = await this.detector.detectProject(absolutePath);
    if (!detected) {
      throw new Error(`Could not detect project type at ${absolutePath}`);
    }

    const adapter = this.adapters.resolve(detected);
    const rawStartSpec = await adapter.buildStartSpec(detected);
    const prepared = await this.prepareStart(rawStartSpec);
    const now = new Date().toISOString();

    const next: RuntimeProject = {
      ...(existing ?? {
        ...detected,
        status: "stopped",
        healthStatus: "unknown",
        stoppedAt: now
      }),
      ...detected,
      status: existing?.status ?? "stopped",
      desiredPort: prepared.desiredPort,
      port: prepared.selectedPort,
      portAutoAdjusted: prepared.autoAdjusted,
      healthCheckUrl: this.buildHealthCheckUrl(prepared.selectedPort, prepared.startSpec.healthPaths),
      startSpec: prepared.startSpec
    };

    if (!next.healthStatus) {
      next.healthStatus = "unknown";
    }
    if (next.status === "stopped" && !next.stoppedAt) {
      next.stoppedAt = now;
    }

    if (existing) {
      await this.store.upsert(next);
      this.emit("status", next);
    }

    return next;
  }

  async inspectPortProcess(projectId: string): Promise<InspectPortProcessResult> {
    const prepared = await this.resolveProjectForPortProcessAction(projectId);
    const processes = await inspectListeningProcessesByPort(prepared.targetPort);
    return {
      project: prepared.project,
      port: prepared.targetPort,
      processes
    };
  }

  async stopPortProcess(projectId: string): Promise<StopPortProcessResult> {
    const prepared = await this.resolveProjectForPortProcessAction(projectId);
    const result = await stopProcessesByPort(prepared.targetPort);
    await this.refreshStatuses();
    const rechecked = await this.recheckProjectPort(prepared.project.path);

    return {
      project: rechecked,
      port: prepared.targetPort,
      occupiedPids: result.occupiedPids,
      stoppedPids: result.stoppedPids
    };
  }

  async inspectFileLocks(targetPath: string): Promise<InspectFileLockResult> {
    const normalizedPath = normalizeProjectPath(targetPath);
    const processes = await inspectFileLockingProcesses(normalizedPath);
    return {
      path: normalizedPath,
      processes
    };
  }

  getLogs(projectId: string, lines = 200): LogEvent[] {
    return this.logBus.getRecent(projectId, lines);
  }

  async close(): Promise<void> {
    await this.stopAllManagedProjects();
    for (const [projectId] of this.healthIntervals.entries()) {
      this.clearHealthInterval(projectId);
    }
    await this.store.close();
  }

  async checkProjectHealth(projectId: string): Promise<RuntimeProject> {
    const current = this.store.get(projectId);
    if (!current) {
      throw new Error(`Project ${projectId} not found`);
    }

    if (!HEALTH_CHECK_ENABLED) {
      const disabled: RuntimeProject = {
        ...current,
        healthStatus: "unknown",
        healthCheckedAt: new Date().toISOString(),
        healthError: undefined
      };
      await this.store.upsert(disabled);
      this.emit("status", disabled);
      return disabled;
    }

    if ((current.status !== "running" && current.status !== "starting") || !current.port) {
      const notRunning: RuntimeProject = {
        ...current,
        healthStatus: "unknown",
        healthCheckedAt: new Date().toISOString(),
        healthError: current.status === "error" ? current.lastError : undefined
      };
      await this.store.upsert(notRunning);
      this.emit("status", notRunning);
      return notRunning;
    }

    const probe = await probeHealth(current.port, this.resolveHealthPaths(current));
    const next: RuntimeProject = {
      ...current,
      healthStatus: probe.status,
      healthCheckedAt: probe.checkedAt,
      healthCheckUrl: probe.activeUrl ?? this.buildHealthCheckUrl(current.port, this.resolveHealthPaths(current)),
      healthError: probe.error
    };

    await this.store.upsert(next);
    this.emit("status", next);
    return next;
  }

  private wireEvents(): void {
    this.supervisor.on("log", (event: LogEvent) => {
      this.logBus.publish(event);
      this.emit("log", event);
    });

    this.supervisor.on("status", async (event: StatusEvent) => {
      const current = this.store.get(event.projectId);
      if (!current) {
        return;
      }

      const next: RuntimeProject = {
        ...current,
        status: event.status,
        pid: event.pid ?? current.pid,
        port: event.port ?? current.port,
        lastExitCode: event.exitCode ?? current.lastExitCode,
        lastError: event.error ?? current.lastError
      };

      if (event.port) {
        next.healthCheckUrl = this.buildHealthCheckUrl(event.port, this.resolveHealthPaths(next));
      }

      if (event.status === "running") {
        next.startedAt = current.startedAt ?? event.timestamp;
        next.stoppedAt = undefined;
        if (!HEALTH_CHECK_ENABLED) {
          next.healthStatus = "unknown";
          next.healthError = undefined;
        }
        this.ensureHealthInterval(event.projectId);
      }

      if (event.status === "stopped" || event.status === "error") {
        next.stoppedAt = event.timestamp;
        next.pid = undefined;
        next.healthStatus = HEALTH_CHECK_ENABLED && event.status === "error" ? "unhealthy" : "unknown";
        if (HEALTH_CHECK_ENABLED && event.status === "error") {
          next.healthError = event.error ?? current.lastError;
        } else {
          next.healthError = undefined;
        }
        this.clearHealthInterval(event.projectId);
      }

      if ((event.status === "starting" || event.status === "running") && event.pid) {
        await this.pidStore.write({
          projectId: event.projectId,
          pid: event.pid,
          writtenAt: event.timestamp,
          projectPath: next.path,
          commandPreview: next.startSpec?.commandPreview
        });
      }

      if (event.status === "stopped" || event.status === "error") {
        await this.pidStore.remove(event.projectId);
      }

      await this.store.upsert(next);
      this.emit("status", next);

      if (HEALTH_CHECK_ENABLED && next.status === "running" && next.port) {
        void this.checkProjectHealth(next.id).catch(() => {
          // Health check failures are reflected as unhealthy in polling flow.
        });
      }
    });
  }

  private async reconcileProjectStatus(project: RuntimeProject): Promise<void> {
    const isActive = project.status === "running" || project.status === "starting";
    if (!isActive) {
      if (project.pid !== undefined) {
        const next: RuntimeProject = {
          ...project,
          pid: undefined
        };
        await this.store.upsert(next);
      }
      await this.pidStore.remove(project.id);
      this.clearHealthInterval(project.id);
      return;
    }

    const pidFromFile = await this.pidStore.read(project.id);
    const pid = pidFromFile?.pid ?? project.pid;
    if (pid && isPidAlive(pid)) {
      const runtimeManagedInMemory = Boolean(this.supervisor.getStartSpec(project.id));
      const runtimePort = runtimeManagedInMemory ? this.supervisor.getRuntimePort(project.id) : undefined;
      const nextStatus = project.status === "starting" && !runtimeManagedInMemory
        ? "running"
        : project.status;
      const targetHealthStatus = HEALTH_CHECK_ENABLED ? (project.healthStatus ?? "unknown") : "unknown";
      const targetHealthError = HEALTH_CHECK_ENABLED ? project.healthError : undefined;

      const needsRuntimeUpdate =
        project.status !== nextStatus ||
        project.pid !== pid ||
        (runtimePort !== undefined && project.port !== runtimePort) ||
        project.stoppedAt !== undefined ||
        project.healthStatus !== targetHealthStatus ||
        project.healthError !== targetHealthError;

      const next: RuntimeProject = needsRuntimeUpdate
        ? {
          ...project,
          status: nextStatus,
          pid,
          port: runtimePort ?? project.port,
          stoppedAt: undefined,
          healthStatus: targetHealthStatus,
          healthError: targetHealthError
        }
        : project;

      if (needsRuntimeUpdate) {
        await this.store.upsert(next);
        this.emit("status", next);
      }

      if (!pidFromFile || pidFromFile.pid !== pid) {
        await this.pidStore.write({
          projectId: next.id,
          pid,
          writtenAt: new Date().toISOString(),
          projectPath: next.path,
          commandPreview: next.startSpec?.commandPreview
        });
      }
      this.ensureHealthInterval(project.id);
      return;
    }

    const next: RuntimeProject = {
      ...project,
      status: "stopped",
      pid: undefined,
      stoppedAt: new Date().toISOString(),
      lastError: "Process is no longer alive",
      healthStatus: "unknown"
    };
    await this.store.upsert(next);
    await this.pidStore.remove(project.id);
    this.clearHealthInterval(project.id);
    this.emit("status", next);
  }

  private async prepareStart(spec: StartSpec): Promise<PreparedStart> {
    const config = spec.portConfig;
    if (!config) {
      return { startSpec: spec };
    }

    const resolved = await resolveAvailablePort(config.preferredPort, {
      host: config.preferredHost
    });
    const nextEnv = {
      ...(spec.env ?? {})
    };
    for (const key of config.envKeys ?? []) {
      nextEnv[key] = String(resolved.selectedPort);
    }

    const nextArgs = [...spec.args];
    if (config.argTemplate && config.argTemplate.length > 0) {
      const tokens = config.argTemplate.map((token) => token === "{port}" ? String(resolved.selectedPort) : token);
      nextArgs.push(...tokens);
    }

    const rendered = {
      ...spec,
      args: nextArgs,
      env: nextEnv,
      commandPreview: `${spec.command} ${nextArgs.join(" ")}`
    };

    return {
      startSpec: rendered,
      desiredPort: resolved.desiredPort,
      selectedPort: resolved.selectedPort,
      autoAdjusted: resolved.autoAdjusted
    };
  }

  private async enrichProjectWithDesiredPort(project: ProjectInfo): Promise<ProjectInfo> {
    const desiredPort = await this.resolveDesiredPort(project);
    if (!desiredPort) {
      return project;
    }

    return {
      ...project,
      desiredPort
    };
  }

  private async resolveDesiredPort(project: ProjectInfo): Promise<number | undefined> {
    try {
      const adapter = this.adapters.resolve(project);
      const startSpec = await adapter.buildStartSpec(project);
      return startSpec.portConfig?.preferredPort;
    } catch {
      return undefined;
    }
  }

  private ensureHealthInterval(projectId: string): void {
    if (!HEALTH_CHECK_ENABLED) {
      return;
    }
    if (this.healthIntervals.has(projectId)) {
      return;
    }

    const handle = setInterval(() => {
      void this.checkProjectHealth(projectId).catch(() => {
        // Keep interval alive even when probe fails.
      });
    }, HEALTH_POLL_MS);
    handle.unref();
    this.healthIntervals.set(projectId, handle);
  }

  private clearHealthInterval(projectId: string): void {
    const current = this.healthIntervals.get(projectId);
    if (!current) {
      return;
    }
    clearInterval(current);
    this.healthIntervals.delete(projectId);
  }

  private async stopAllManagedProjects(): Promise<void> {
    const projects = this.store.list();
    for (const project of projects) {
      const shouldStop = project.status === "running" || project.status === "starting" || project.pid !== undefined;
      if (!shouldStop) {
        continue;
      }

      try {
        // Reuse single-project shutdown flow so status/pid/health are updated consistently.
        await this.stopProject(project.id);
      } catch (error) {
        if (project.pid) {
          try {
            await this.supervisor.stopPid(project.pid);
          } catch {
            // Best effort during global shutdown.
          }
        }
        this.clearHealthInterval(project.id);
        await this.pidStore.remove(project.id);
        const current = this.store.get(project.id) ?? project;
        const next: RuntimeProject = {
          ...current,
          status: "stopped",
          pid: undefined,
          stoppedAt: new Date().toISOString(),
          healthStatus: "unknown",
          lastError: `Failed to stop during shutdown: ${normalizeError(error)}`
        };
        await this.store.upsert(next);
        this.emit("status", next);
      }
    }
  }

  private resolveHealthPaths(project: RuntimeProject): string[] {
    const fromSpec = project.startSpec?.healthPaths;
    if (fromSpec && fromSpec.length > 0) {
      return fromSpec;
    }

    if (project.healthCheckUrl) {
      try {
        const url = new URL(project.healthCheckUrl);
        return [url.pathname || "/"];
      } catch {
        // Ignore malformed persisted urls.
      }
    }

    try {
      const adapter = this.adapters.resolve(project);
      const fromAdapter = adapter.getHealthPaths?.(project);
      if (fromAdapter && fromAdapter.length > 0) {
        return fromAdapter;
      }
    } catch {
      // Keep default fallback when adapter cannot be resolved.
    }

    return ["/"];
  }

  private buildHealthCheckUrl(port?: number, paths?: string[]): string | undefined {
    if (!port) {
      return undefined;
    }

    const candidates = paths && paths.length > 0 ? paths : ["/"];
    const first = candidates[0].startsWith("/") ? candidates[0] : `/${candidates[0]}`;
    return `http://127.0.0.1:${port}${first}`;
  }

  private async resolveProjectForPortProcessAction(projectId: string): Promise<{
    project: RuntimeProject;
    targetPort: number;
  }> {
    const current = this.store.get(projectId);
    if (!current) {
      throw new Error(`Project ${projectId} not found`);
    }

    await this.reconcileProjectStatus(current);
    const refreshedCurrent = this.store.get(projectId) ?? current;
    if (refreshedCurrent.status === "running" || refreshedCurrent.status === "starting") {
      throw new Error(`Project ${projectId} is running. Stop it before disabling port process.`);
    }

    const targetPort = refreshedCurrent.desiredPort ?? refreshedCurrent.port;
    if (!targetPort) {
      throw new Error(`Project ${projectId} has no resolved port. Re-check port first.`);
    }

    return {
      project: refreshedCurrent,
      targetPort
    };
  }
}

function normalizeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function parseHealthCheckEnabled(rawValue: string | undefined): boolean {
  const normalized = (rawValue ?? "off").trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return ["1", "on", "true", "enabled", "yes"].includes(normalized);
}

function isNodeModulesProjectPath(projectPath: string): boolean {
  return /[\\/]+node_modules(?:[\\/]|$)/i.test(normalizeProjectPath(projectPath));
}
