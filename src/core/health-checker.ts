import { HealthStatus } from "./types.js";

const DEFAULT_TIMEOUT_MS = 1800;
const MAX_RESPONSE_BYTES = 64 * 1024;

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
  let lastUnknownError = "No health endpoint responded";
  const unhealthyErrors: string[] = [];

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
    if (result.status === "unhealthy") {
      unhealthyErrors.push(result.error ?? `unhealthy at ${normalizedPath}`);
      continue;
    }
    lastUnknownError = result.error ?? lastUnknownError;
  }

  const activeUrl = `http://127.0.0.1:${port}${normalizePath(candidates[0])}`;
  if (unhealthyErrors.length > 0) {
    return {
      status: "unhealthy",
      checkedAt,
      activeUrl,
      error: unhealthyErrors[0]
    };
  }

  return {
    status: "unknown",
    checkedAt,
    activeUrl,
    error: lastUnknownError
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
    const body = await safeReadBody(response);
    const bodyStatus = parseHealthStatus(body, response.headers.get("content-type"));

    if (bodyStatus === "healthy") {
      return {
        status: "healthy"
      };
    }
    if (bodyStatus === "unhealthy") {
      return {
        status: "unhealthy",
        error: "health payload indicates DOWN"
      };
    }

    if (response.ok) {
      return {
        status: "healthy"
      };
    }
    if (response.status >= 500) {
      return {
        status: "unhealthy",
        error: `HTTP ${response.status}`
      };
    }
    return {
      status: "unknown",
      error: `HTTP ${response.status}`
    };
  } catch (error) {
    return {
      status: "unknown",
      error: error instanceof Error ? error.message : String(error)
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function safeReadBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      return text.slice(0, MAX_RESPONSE_BYTES);
    }
    return text;
  } catch {
    return "";
  }
}

function parseHealthStatus(rawBody: string, contentType: string | null): HealthStatus | undefined {
  const body = rawBody.trim();
  if (!body) {
    return undefined;
  }

  const seemsJson = (contentType ?? "").toLowerCase().includes("application/json") || body.startsWith("{");
  if (!seemsJson) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(body) as unknown;
    const statusValue = readHealthStatusField(parsed);
    if (!statusValue) {
      return undefined;
    }
    const normalized = statusValue.toUpperCase();
    if (normalized === "UP" || normalized === "OK" || normalized === "HEALTHY") {
      return "healthy";
    }
    if (normalized === "DOWN" || normalized === "OUT_OF_SERVICE" || normalized === "UNHEALTHY") {
      return "unhealthy";
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function readHealthStatusField(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") {
    return undefined;
  }
  const directStatus = (payload as Record<string, unknown>).status;
  if (typeof directStatus === "string" && directStatus.trim()) {
    return directStatus.trim();
  }

  const nestedHealth = (payload as Record<string, unknown>).health;
  if (!nestedHealth || typeof nestedHealth !== "object") {
    return undefined;
  }
  const nestedStatus = (nestedHealth as Record<string, unknown>).status;
  if (typeof nestedStatus === "string" && nestedStatus.trim()) {
    return nestedStatus.trim();
  }
  return undefined;
}

function normalizePath(input: string): string {
  if (!input.startsWith("/")) {
    return `/${input}`;
  }
  return input;
}
