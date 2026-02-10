import { createServer } from "node:net";

export interface ResolvedPort {
  desiredPort: number;
  selectedPort: number;
  autoAdjusted: boolean;
}

const DEFAULT_MAX_OFFSET = 30;

export async function resolveAvailablePort(
  desiredPort: number,
  options: {
    maxOffset?: number;
    host?: string;
  } = {}
): Promise<ResolvedPort> {
  const maxOffset = options.maxOffset ?? DEFAULT_MAX_OFFSET;
  const host = options.host ?? "127.0.0.1";

  for (let offset = 0; offset <= maxOffset; offset += 1) {
    const port = desiredPort + offset;
    if (port > 65535) {
      break;
    }

    // eslint-disable-next-line no-await-in-loop
    const available = await isPortAvailable(port, host);
    if (available) {
      return {
        desiredPort,
        selectedPort: port,
        autoAdjusted: port !== desiredPort
      };
    }
  }

  throw new Error(`No available port found for host ${host} from ${desiredPort} to ${desiredPort + maxOffset}`);
}

export async function isPortAvailable(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const server = createServer();
    server.unref();

    const done = (available: boolean) => {
      server.removeAllListeners("error");
      server.removeAllListeners("listening");
      try {
        server.close();
      } catch {
        // ignore close error
      }
      resolve(available);
    };

    server.once("error", () => done(false));
    server.once("listening", () => done(true));
    server.listen(port, host);
  });
}
