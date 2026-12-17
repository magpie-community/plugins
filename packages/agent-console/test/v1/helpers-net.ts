// Small network helpers for tests: get a free port, send requests with explicit Host/Origin headers.
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { freePort as freePortShared, startOnFreePort } from "../../../../scripts/free-port.mjs";

// A port the kernel handed out a moment ago. Nothing keeps it: the server
// that binds it later may find it taken by another :0 listener, so a bind
// that follows is tried again on another port (plugins#2596).
export async function freePort(): Promise<number> {
  return freePortShared();
}

// The same, for a server this test starts itself: the port is the server's
// own from the start.
export { startOnFreePort };

// Whether the port can be bound again (used to confirm the gate has closed)
export async function canBind(port: number): Promise<boolean> {
  const server = net.createServer();
  const ok = await new Promise<boolean>((resolve) => {
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => resolve(true));
  });
  if (ok) await new Promise<void>((resolve) => server.close(() => resolve()));
  return ok;
}

export type Reply = { status: number; headers: http.IncomingHttpHeaders; body: string };

export function request(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        agent: false,
        headers: { host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitFor(check: () => boolean, timeoutMs: number, stepMs = 100): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return check();
}
