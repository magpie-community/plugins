// The types of scripts/free-port.mjs, for the TypeScript test files
// that use it.
import type { Server } from "node:net";

export declare function freePort(host?: string): Promise<number>;
export declare function freePorts(count: number, host?: string): Promise<number[]>;
export declare function listenFree(server: Server, host?: string): Promise<number>;
export declare function startOnFreePort<T>(
  start: (port: number) => T | Promise<T>,
  options?: {
    attempts?: number;
    taken?: (error: unknown) => boolean;
  },
): Promise<{ port: number; value: T }>;
export declare function startOnPort<T>(
  port: number,
  start: (port: number) => T | Promise<T>,
  options?: {
    attempts?: number;
    waitMs?: number;
    taken?: (error: unknown) => boolean;
  },
): Promise<{ port: number; value: T }>;
