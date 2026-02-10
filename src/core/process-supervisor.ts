import { execFile, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { promisify } from "node:util";

import { LogEvent, RuntimeStatus, StartSpec, StatusEvent, StreamKind } from "./types.js";

const execFileAsync = promisify(execFile);
const STOP_TIMEOUT_MS = 8000;
const PARTIAL_LINE_FLUSH_MS = 700;

interface RunningProcess {
  projectId: string;
  startSpec: StartSpec;
  process: ReturnType<typeof spawn>;
  port?: number;
  stopping: boolean;
}

export class ProcessSupervisor extends EventEmitter {
  private readonly running = new Map<string, RunningProcess>();

  start(projectId: string, startSpec: StartSpec): void {
    const existing = this.running.get(projectId);
    if (existing && !existing.process.killed) {
      throw new Error(`Project ${projectId} is already running`);
    }

    const child = spawn(startSpec.command, startSpec.args, {
      cwd: startSpec.cwd,
      env: {
        ...process.env,
        ...(startSpec.env ?? {})
      },
      shell: true,
      windowsHide: true
    });

    const record: RunningProcess = {
      projectId,
      startSpec,
      process: child,
      stopping: false
    };
    this.running.set(projectId, record);

    this.emitStatus({
      projectId,
      status: "starting",
      pid: child.pid,
      timestamp: new Date().toISOString()
    });
    this.emitLog(projectId, "stdout", `>>> Launch: ${startSpec.commandPreview}`);
    this.emitLog(projectId, "stdout", `>>> CWD: ${startSpec.cwd}`);

    this.attachStream(projectId, child.stdout, "stdout", record);
    this.attachStream(projectId, child.stderr, "stderr", record);

    child.once("spawn", () => {
      this.emitStatus({
        projectId,
        status: "running",
        pid: child.pid,
        timestamp: new Date().toISOString()
      });
    });

    child.once("error", (error) => {
      this.running.delete(projectId);
      this.emitStatus({
        projectId,
        status: "error",
        pid: child.pid,
        error: error.message,
        timestamp: new Date().toISOString()
      });
    });

    child.once("exit", (exitCode) => {
      const removed = this.running.get(projectId);
      this.running.delete(projectId);

      let status: RuntimeStatus = "stopped";
      if (!removed?.stopping && exitCode && exitCode !== 0) {
        status = "error";
      }

      this.emitStatus({
        projectId,
        status,
        pid: child.pid,
        exitCode,
        timestamp: new Date().toISOString()
      });
    });
  }

  async stop(projectId: string): Promise<boolean> {
    const current = this.running.get(projectId);
    if (!current) {
      return false;
    }

    current.stopping = true;
    const pid = current.process.pid;
    if (!pid) {
      return false;
    }

    if (process.platform === "win32") {
      await execFileAsync("taskkill", ["/PID", String(pid), "/T", "/F"]);
      return true;
    }

    current.process.kill("SIGTERM");
    const timeout = setTimeout(() => {
      current.process.kill("SIGKILL");
    }, STOP_TIMEOUT_MS);

    await new Promise<void>((resolve) => {
      current.process.once("exit", () => {
        clearTimeout(timeout);
        resolve();
      });
    });

    return true;
  }

  getStartSpec(projectId: string): StartSpec | undefined {
    return this.running.get(projectId)?.startSpec;
  }

  private attachStream(
    projectId: string,
    stream: NodeJS.ReadableStream | null,
    streamKind: StreamKind,
    record: RunningProcess
  ): void {
    if (!stream) {
      return;
    }

    let buffer = "";
    let finalized = false;
    let partialFlushTimer: NodeJS.Timeout | undefined;
    const emitParsedLine = (line: string) => {
      this.emitLog(projectId, streamKind, line);
      const detectedPort = this.tryExtractPort(line);
      if (detectedPort && detectedPort !== record.port) {
        record.port = detectedPort;
        this.emitStatus({
          projectId,
          status: "running",
          pid: record.process.pid,
          port: detectedPort,
          timestamp: new Date().toISOString()
        });
      }
    };
    const clearPartialFlushTimer = () => {
      if (!partialFlushTimer) {
        return;
      }
      clearTimeout(partialFlushTimer);
      partialFlushTimer = undefined;
    };
    const flushBufferedLine = () => {
      if (buffer.length === 0) {
        return;
      }
      emitParsedLine(buffer);
      buffer = "";
    };
    const schedulePartialFlush = () => {
      clearPartialFlushTimer();
      if (buffer.length === 0) {
        return;
      }
      partialFlushTimer = setTimeout(() => {
        partialFlushTimer = undefined;
        flushBufferedLine();
      }, PARTIAL_LINE_FLUSH_MS);
      partialFlushTimer.unref();
    };
    const flushRemainder = () => {
      if (finalized) {
        return;
      }
      finalized = true;
      clearPartialFlushTimer();
      flushBufferedLine();
    };

    stream.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r\n|\r|\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        emitParsedLine(line);
      }
      schedulePartialFlush();
    });

    stream.once("end", flushRemainder);
    stream.once("close", flushRemainder);
    stream.once("error", flushRemainder);
  }

  private tryExtractPort(line: string): number | undefined {
    const patterns = [
      /(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})/i,
      /port(?:\(s\))?[:=\s]+(\d{2,5})/i
    ];
    for (const pattern of patterns) {
      const match = line.match(pattern);
      if (match) {
        const port = Number.parseInt(match[1], 10);
        if (port > 0 && port <= 65535) {
          return port;
        }
      }
    }
    return undefined;
  }

  private emitLog(projectId: string, stream: StreamKind, line: string): void {
    const event: LogEvent = {
      projectId,
      stream,
      line,
      timestamp: new Date().toISOString()
    };
    this.emit("log", event);
  }

  private emitStatus(event: StatusEvent): void {
    this.emit("status", event);
  }
}
