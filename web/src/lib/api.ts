import type { LogEvent, ScanHistoryEntry } from "@/types";

export async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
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

export function normalizeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

export function subscribeToProjectLogs(socket: WebSocket | null, projectId: string): void {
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

export async function loadLogs(projectId: string, setLogText: (value: string) => void): Promise<void> {
  const logs = await requestJson<LogEvent[]>(`/api/projects/${projectId}/logs?lines=300`);
  setLogText(
    logs
      .map((line) => `[${line.stream}] ${line.line}`)
      .join("\n")
  );
}

export async function loadScanHistory(
  setScanHistory: (value: ScanHistoryEntry[]) => void,
  limit = 10
): Promise<void> {
  const history = await requestJson<ScanHistoryEntry[]>(`/api/scans/history?limit=${limit}`);
  setScanHistory(history);
}
