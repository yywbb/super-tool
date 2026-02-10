import { readFile } from "node:fs/promises";
import path from "node:path";

import { fileExists } from "./utils.js";

interface PortDetectionResult {
  port?: number;
  host?: string;
  source?: string;
}

interface NodePortScanOptions {
  projectType: string;
  scriptCommand?: string;
}

interface ScriptRuntimeConfig {
  port?: number;
  host?: string;
  envAssignments: Record<string, string>;
}

interface JsConfigScanResult {
  port?: number;
  host?: string;
}

interface EnvKeyResolution {
  value?: string;
  key?: string;
  source?: string;
}

const JAVA_CONFIG_CANDIDATES = [
  "src/main/resources/application.properties",
  "src/main/resources/application.yml",
  "src/main/resources/application.yaml",
  "application.properties",
  "application.yml",
  "application.yaml"
];

const NODE_ENV_CANDIDATES = [
  ".env",
  ".env.local",
  ".env.development",
  ".env.development.local"
];

const NODE_PORT_ENV_KEYS = ["VITE_PORT", "PORT", "DEV_SERVER_PORT", "SERVER_PORT"];
const NODE_HOST_ENV_KEYS = ["VITE_HOST", "HOST", "DEV_SERVER_HOST"];

const VITE_CONFIG_CANDIDATES = [
  "vite.config.ts",
  "vite.config.js",
  "vite.config.mts",
  "vite.config.mjs",
  "vite.config.cts",
  "vite.config.cjs"
];

const VUE_CLI_CONFIG_CANDIDATES = [
  "vue.config.js",
  "vue.config.ts",
  "vue.config.cjs",
  "vue.config.mjs"
];

export async function detectJavaPortFromConfig(projectPath: string): Promise<PortDetectionResult> {
  for (const relativePath of JAVA_CONFIG_CANDIDATES) {
    const absolutePath = path.join(projectPath, relativePath);
    if (!(await fileExists(absolutePath))) {
      continue;
    }

    // eslint-disable-next-line no-await-in-loop
    const content = await readFile(absolutePath, "utf8");
    const isProperties = relativePath.endsWith(".properties");
    const port = isProperties ? parsePropertiesPort(content) : parseYamlPort(content);
    if (port) {
      return {
        port,
        source: relativePath
      };
    }
  }

  return {};
}

export async function detectNodePortFromConfig(
  projectPath: string,
  options: NodePortScanOptions
): Promise<PortDetectionResult> {
  const scriptRuntime = parseScriptRuntimeConfig(options.scriptCommand ?? "");
  if (scriptRuntime.port) {
    return {
      port: scriptRuntime.port,
      host: scriptRuntime.host,
      source: "package.json scripts"
    };
  }

  const envVars: Record<string, string> = {};
  const envSources: Record<string, string> = {};

  for (const relativePath of NODE_ENV_CANDIDATES) {
    const absolutePath = path.join(projectPath, relativePath);
    if (!(await fileExists(absolutePath))) {
      continue;
    }

    // eslint-disable-next-line no-await-in-loop
    const content = await readFile(absolutePath, "utf8");
    const parsed = parseDotEnvValues(content);
    for (const [key, value] of Object.entries(parsed)) {
      envVars[key] = value;
      envSources[key] = relativePath;
    }
  }

  for (const [key, value] of Object.entries(scriptRuntime.envAssignments)) {
    envVars[key] = value;
    envSources[key] = "package.json scripts";
  }

  const envPort = resolveEnvKey(envVars, envSources, NODE_PORT_ENV_KEYS, parsePortValue);
  const envHost = resolveEnvKey(envVars, envSources, NODE_HOST_ENV_KEYS, normalizeHost);
  let preferredHost = scriptRuntime.host ?? envHost.value;

  const frameworkConfigs = [
    ...VITE_CONFIG_CANDIDATES,
    ...(options.projectType === "vue" ? VUE_CLI_CONFIG_CANDIDATES : [])
  ];

  for (const relativePath of frameworkConfigs) {
    const absolutePath = path.join(projectPath, relativePath);
    if (!(await fileExists(absolutePath))) {
      continue;
    }

    // eslint-disable-next-line no-await-in-loop
    const content = await readFile(absolutePath, "utf8");
    const parsed = parseJsConfig(content, envVars);
    if (parsed.host) {
      preferredHost = parsed.host;
    }
    if (parsed.port) {
      return {
        port: parsed.port,
        host: preferredHost,
        source: relativePath
      };
    }
  }

  if (envPort.value) {
    const parsed = parsePortValue(envPort.value);
    if (parsed) {
      return {
        port: parsed,
        host: preferredHost,
        source: formatEnvSource(envPort.source, envPort.key)
      };
    }
  }

  if (preferredHost) {
    return {
      host: preferredHost,
      source: formatEnvSource(envHost.source, envHost.key)
    };
  }

  return {};
}

function parsePropertiesPort(content: string): number | undefined {
  for (const line of content.split(/\r?\n/)) {
    const normalized = line.trim();
    if (!normalized || normalized.startsWith("#") || normalized.startsWith("!")) {
      continue;
    }
    const match = normalized.match(/^server\.port\s*[:=]\s*(.+)$/i);
    if (!match) {
      continue;
    }
    const parsed = parsePortValue(match[1]);
    if (parsed) {
      return parsed;
    }
  }
  return undefined;
}

function parseYamlPort(content: string): number | undefined {
  const direct = content.match(/^\s*server\.port\s*:\s*(.+)\s*$/im);
  if (direct) {
    const parsed = parsePortValue(direct[1]);
    if (parsed) {
      return parsed;
    }
  }

  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const serverLine = lines[index];
    const serverMatch = serverLine.match(/^(\s*)server\s*:\s*$/);
    if (!serverMatch) {
      continue;
    }

    const serverIndent = serverMatch[1].length;
    for (let child = index + 1; child < lines.length; child += 1) {
      const line = lines[child];
      if (!line.trim() || line.trim().startsWith("#")) {
        continue;
      }

      const indent = line.match(/^(\s*)/)?.[1].length ?? 0;
      if (indent <= serverIndent) {
        break;
      }

      const portMatch = line.match(/^\s*port\s*:\s*(.+)\s*$/);
      if (!portMatch) {
        continue;
      }
      const parsed = parsePortValue(portMatch[1]);
      if (parsed) {
        return parsed;
      }
    }
  }

  return undefined;
}

function parseDotEnvValues(content: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const normalized = line.trim();
    if (!normalized || normalized.startsWith("#")) {
      continue;
    }
    const cleaned = normalized.replace(/^export\s+/, "");
    const match = cleaned.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) {
      continue;
    }
    values[match[1]] = normalizeDotEnvValue(match[2]);
  }
  return values;
}

function parseJsConfig(content: string, envVars: Record<string, string>): JsConfigScanResult {
  const server = parseConfigBlock(content, "server", envVars);
  const devServer = parseConfigBlock(content, "devServer", envVars);

  const genericPort = parsePortExpression(
    content.match(/\bport\s*:\s*([^,\n\r}]+)/m)?.[1],
    envVars
  );
  const genericHost = parseHostExpression(
    content.match(/\bhost\s*:\s*([^,\n\r}]+)/m)?.[1],
    envVars
  );

  return {
    port: server.port ?? devServer.port ?? genericPort,
    host: server.host ?? devServer.host ?? genericHost
  };
}

function parseConfigBlock(
  content: string,
  blockName: "server" | "devServer",
  envVars: Record<string, string>
): JsConfigScanResult {
  const portExpression = extractConfigFieldExpression(content, blockName, "port");
  const hostExpression = extractConfigFieldExpression(content, blockName, "host");

  return {
    port: parsePortExpression(portExpression, envVars),
    host: parseHostExpression(hostExpression, envVars)
  };
}

function extractConfigFieldExpression(
  content: string,
  blockName: "server" | "devServer",
  fieldName: "port" | "host"
): string | undefined {
  const pattern = new RegExp(
    `\\b${blockName}\\b\\s*:\\s*\\{[\\s\\S]*?\\b${fieldName}\\b\\s*:\\s*([^,\\n\\r}]+)`,
    "m"
  );
  const match = content.match(pattern);
  if (!match) {
    return undefined;
  }
  return match[1].trim();
}

function parsePortExpression(expression: string | undefined, envVars: Record<string, string>): number | undefined {
  if (!expression) {
    return undefined;
  }

  const direct = parsePortValue(expression);
  if (direct) {
    return direct;
  }

  for (const envKey of extractEnvRefs(expression)) {
    const envValue = envVars[envKey];
    if (!envValue) {
      continue;
    }
    const parsed = parsePortValue(envValue);
    if (parsed) {
      return parsed;
    }
  }

  const fallback = expression.match(/(?:\?\?|\|\|)\s*(\d{2,5})/);
  if (fallback) {
    return normalizePort(fallback[1]);
  }

  const numericCall = expression.match(/(?:Number|parseInt)\(\s*['"]?(\d{2,5})['"]?/i);
  if (numericCall) {
    return normalizePort(numericCall[1]);
  }

  return undefined;
}

function parseHostExpression(expression: string | undefined, envVars: Record<string, string>): string | undefined {
  if (!expression) {
    return undefined;
  }

  const normalized = expression.trim();

  for (const envKey of extractEnvRefs(normalized)) {
    const value = envVars[envKey];
    if (!value) {
      continue;
    }
    const parsed = normalizeHost(value);
    if (parsed) {
      return parsed;
    }
  }

  const fallbackLiteral = normalized.match(/(?:\?\?|\|\|)\s*(['"`][^'"`]+['"`]|true)/i);
  if (fallbackLiteral) {
    const parsed = normalizeHost(fallbackLiteral[1]);
    if (parsed) {
      return parsed;
    }
  }

  return normalizeHost(normalized);
}

function parseScriptRuntimeConfig(scriptCommand: string): ScriptRuntimeConfig {
  if (!scriptCommand) {
    return {
      envAssignments: {}
    };
  }

  const envAssignments = parseInlineEnvAssignments(scriptCommand);
  let port = resolveEnvKey(envAssignments, {}, NODE_PORT_ENV_KEYS, parsePortValue).value;
  let host = resolveEnvKey(envAssignments, {}, NODE_HOST_ENV_KEYS, normalizeHost).value;

  const portLong = scriptCommand.match(/--port(?:=|\s+)(\d{2,5})(?=\s|$)/i);
  if (portLong) {
    port = portLong[1];
  }

  const portShort = scriptCommand.match(/(?:^|\s)-p\s+(\d{2,5})(?=\s|$)/i);
  if (portShort) {
    port = portShort[1];
  }

  const hostLong = scriptCommand.match(/--host(?:=|\s+)([^\s]+)/i);
  if (hostLong) {
    host = normalizeHost(hostLong[1]) ?? host;
  } else if (/(?:^|\s)--host(?=\s|$)/i.test(scriptCommand)) {
    host = "0.0.0.0";
  }

  return {
    port: port ? parsePortValue(port) : undefined,
    host,
    envAssignments
  };
}

function parseInlineEnvAssignments(command: string): Record<string, string> {
  const values: Record<string, string> = {};
  const regex = /\b([A-Z][A-Z0-9_]*)=("[^"]*"|'[^']*'|[^\s]+)/g;

  for (const match of command.matchAll(regex)) {
    const key = match[1];
    const value = normalizeDotEnvValue(match[2]);
    values[key] = value;
  }

  return values;
}

function resolveEnvKey(
  envVars: Record<string, string>,
  envSources: Record<string, string>,
  keys: string[],
  normalizer: (value: string) => string | number | undefined
): EnvKeyResolution {
  for (const key of keys) {
    const value = envVars[key];
    if (value === undefined) {
      continue;
    }
    const parsed = normalizer(value);
    if (parsed === undefined) {
      continue;
    }
    return {
      value: String(parsed),
      key,
      source: envSources[key]
    };
  }

  return {};
}

function extractEnvRefs(expression: string): string[] {
  const refs = new Set<string>();
  const dotAccess = /(?:process\.env|import\.meta\.env|env)\.([A-Z][A-Z0-9_]*)/g;
  const bracketAccess = /(?:process\.env|import\.meta\.env|env)\[['"]([A-Z][A-Z0-9_]*)['"]\]/g;

  for (const match of expression.matchAll(dotAccess)) {
    refs.add(match[1]);
  }
  for (const match of expression.matchAll(bracketAccess)) {
    refs.add(match[1]);
  }

  return [...refs];
}

function normalizeDotEnvValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }

  if (
    (trimmed.startsWith("\"") && trimmed.endsWith("\"")) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }

  return trimmed.replace(/\s+#.*$/, "").trim();
}

function formatEnvSource(source: string | undefined, key: string | undefined): string {
  if (source) {
    if (key) {
      return `${source} (${key})`;
    }
    return source;
  }

  return ".env*";
}

function parsePortValue(raw: string): number | undefined {
  const normalized = raw
    .trim()
    .replace(/[,;]$/, "")
    .replace(/^['"`]|['"`]$/g, "")
    .replace(/\s+#.*$/, "")
    .trim();

  const direct = normalized.match(/^\d{2,5}$/);
  if (direct) {
    return normalizePort(direct[0]);
  }

  const envDefault = normalized.match(/\$\{[^:}]+:(\d{2,5})\}/);
  if (envDefault) {
    return normalizePort(envDefault[1]);
  }

  return undefined;
}

function normalizeHost(raw: string): string | undefined {
  const normalized = raw
    .trim()
    .replace(/[,;]$/, "")
    .replace(/^['"`]|['"`]$/g, "")
    .trim();

  if (!normalized) {
    return undefined;
  }

  if (/^true$/i.test(normalized)) {
    return "0.0.0.0";
  }

  if (/^false$/i.test(normalized)) {
    return undefined;
  }

  if (!/^[A-Za-z0-9._:\-\[\]]+$/.test(normalized)) {
    return undefined;
  }

  return normalized;
}

function normalizePort(raw: string): number | undefined {
  const port = Number.parseInt(raw, 10);
  if (Number.isNaN(port) || port <= 0 || port > 65535) {
    return undefined;
  }
  return port;
}
