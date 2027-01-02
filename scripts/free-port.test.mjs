// plugins#2596: a helper that freed a port and let something bind it
// later lost the port to any other :0 listener in between — the bind that
// followed found it taken and failed with EADDRINUSE.
//
// The helpers here don't reserve a port number and let go of it: the port a
// fake uses belongs to the socket that holds it, and a service that binds
// the port itself is started again on another port when it finds the one it
// was given taken.
import { expect, test } from "bun:test";
import net from "node:net";
import { freePort, freePorts, listenFree, startOnFreePort } from "./free-port.mjs";

test("a port a fake bound is not free for someone else", async () => {
  const fake = net.createServer();
  const port = await listenFree(fake);
  try {
    expect(port).toBeGreaterThan(0);
    // the port the kernel gave the fake is the fake's: another :0 listener
    // cannot take it while the fake holds it
    const neighbour = net.createServer();
    await expect(
      new Promise((resolve, reject) => {
        neighbour.once("error", reject);
        neighbour.listen(port, "127.0.0.1", () => resolve("bound"));
      }),
    ).rejects.toThrow(/EADDRINUSE/);
  } finally {
    await new Promise((resolve) => fake.close(() => resolve(undefined)));
  }
});

test("a bind that lost the port is tried again on another one", async () => {
  const neighbour = net.createServer();
  const servers = [];
  let attempts = 0;
  try {
    const { port, value } = await startOnFreePort(async (port) => {
      attempts++;
      if (attempts === 1) {
        // the port is taken in between: it was reserved a moment ago and
        // let go, and another :0 listener took it
        await new Promise((resolve, reject) => {
          neighbour.once("error", reject);
          neighbour.listen(port, "127.0.0.1", () => resolve(undefined));
        });
      }
      const server = net.createServer();
      servers.push(server);
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => resolve(undefined));
      });
      return server;
    });
    // the first bind lost the port and was tried again
    expect(attempts).toBe(2);
    expect(value.address().port).toBe(port);
  } finally {
    await new Promise((resolve) => neighbour.close(() => resolve(undefined)));
    for (const server of servers) await new Promise((resolve) => server.close(() => resolve(undefined)));
  }
});

test("freePort gives a port on the loopback, and it is free when it is handed out", async () => {
  const port = await freePort();
  expect(port).toBeGreaterThan(0);
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(undefined));
  });
  await new Promise((resolve) => server.close(() => resolve(undefined)));
});

test("freePorts never hands out one port twice, and each is free when handed out", async () => {
  for (let round = 0; round < 50; round++) {
    const ports = await freePorts(3);
    expect(new Set(ports).size).toBe(3);
    const servers = ports.map(() => net.createServer());
    try {
      for (const [i, server] of servers.entries()) {
        await new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(ports[i], "127.0.0.1", () => resolve(undefined));
        });
      }
    } finally {
      await Promise.all(servers.map((server) => new Promise((resolve) => server.close(() => resolve(undefined)))));
    }
  }
});
