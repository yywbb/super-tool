import { HealthStatus } from "./types.js";

const DEFAULT_TIMEOUT_MS = 1800;

export interface HealthProbeResult {
  status: HealthStatus;
  checkedAt: string;
  activeUrl?: string;
  error?: string;
}

export async function probeHealth(
  port: number,
  paths: string[],
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<HealthProbeResult> {
  const checkedAt = new Date().toISOString();
  const candidates = paths.length > 0 ? paths : ["/"];
  let lastError = "No health endpoint responded";

  for (const endpointPath of candidates) {
    const normalizedPath = normalizePath(endpointPath);
    const url = `http://127.0.0.1:${port}${normalizedPath}`;
    // eslint-disable-next-line no-await-in-loop
    const result = await probeSingleUrl(url, timeoutMs);
    if (result.status === "healthy") {
      return {
        status: "healthy",
        checkedAt,
        activeUrl: url
      };
    }
    lastError = result.error ?? lastError;
  }

  return {
    status: "unhealthy",
    checkedAt,
    activeUrl: `http://127.0.0.1:${port}${normalizePath(candidates[0])}`,
    error: lastError
  };
}

async function probeSingleUrl(url: string, timeoutMs: number): Promise<{ status: HealthStatus; error?: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: "GET",
      signal: controller.signal
    });
    return {
      status: response.ok ? "healthy" : "unhealthy",
      error: response.ok ? undefined : `HTTP ${response.status}`
    };
  } catch (error) {
    return {
      status: "unhealthy",
      error: error instanceof Error ? error.message : String(error)
    };
  } finally {
    clearTimeout(timeout);
  }
}

function normalizePath(input: string): string {
  if (!input.startsWith("/")) {
    return `/${input}`;
  }
  return input;
}

