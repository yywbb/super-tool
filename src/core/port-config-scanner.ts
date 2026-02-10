import { readFile } from "node:fs/promises";
import path from "node:path";

import { fileExists } from "./utils.js";

interface PortDetectionResult {
  port?: number;
  source?: string;
}

interface NodePortScanOptions {
  projectType: "vue" | "react";
  scriptCommand?: string;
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
  const scriptPort = parseScriptPort(options.scriptCommand ?? "");
  if (scriptPort) {
    return {
      port: scriptPort,
      source: "package.json scripts"
    };
  }

  for (const relativePath of NODE_ENV_CANDIDATES) {
    const absolutePath = path.join(projectPath, relativePath);
    if (!(await fileExists(absolutePath))) {
      continue;
    }

    // eslint-disable-next-line no-await-in-loop
    const content = await readFile(absolutePath, "utf8");
    const port = parseDotEnvPort(content);
    if (port) {
      return {
        port,
        source: relativePath
      };
    }
  }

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
    const port = parseJsConfigPort(content);
    if (port) {
      return {
        port,
        source: relativePath
      };
    }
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

function parseDotEnvPort(content: string): number | undefined {
  for (const line of content.split(/\r?\n/)) {
    const normalized = line.trim();
    if (!normalized || normalized.startsWith("#")) {
      continue;
    }
    const match = normalized.match(/^PORT\s*=\s*(.+)$/);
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

function parseJsConfigPort(content: string): number | undefined {
  const serverBlockPort = content.match(/server\s*:\s*\{[\s\S]*?port\s*:\s*(\d{2,5})/m);
  if (serverBlockPort) {
    return normalizePort(serverBlockPort[1]);
  }

  const devServerPort = content.match(/devServer\s*:\s*\{[\s\S]*?port\s*:\s*(\d{2,5})/m);
  if (devServerPort) {
    return normalizePort(devServerPort[1]);
  }

  const genericPort = content.match(/port\s*:\s*(\d{2,5})/m);
  if (genericPort) {
    return normalizePort(genericPort[1]);
  }

  return undefined;
}

function parseScriptPort(scriptCommand: string): number | undefined {
  if (!scriptCommand) {
    return undefined;
  }

  const portLong = scriptCommand.match(/--port(?:=|\s+)(\d{2,5})(?=\s|$)/i);
  if (portLong) {
    return normalizePort(portLong[1]);
  }

  const portShort = scriptCommand.match(/(?:^|\s)-p\s+(\d{2,5})(?=\s|$)/i);
  if (portShort) {
    return normalizePort(portShort[1]);
  }

  return undefined;
}

function parsePortValue(raw: string): number | undefined {
  const unquoted = raw.trim().replace(/^['"]|['"]$/g, "");
  const direct = unquoted.match(/^\d{2,5}$/);
  if (direct) {
    return normalizePort(direct[0]);
  }

  const envDefault = unquoted.match(/\$\{[^:}]+:(\d{2,5})\}/);
  if (envDefault) {
    return normalizePort(envDefault[1]);
  }

  return undefined;
}

function normalizePort(raw: string): number | undefined {
  const port = Number.parseInt(raw, 10);
  if (Number.isNaN(port) || port <= 0 || port > 65535) {
    return undefined;
  }
  return port;
}

