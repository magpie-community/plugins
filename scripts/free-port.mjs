// A port for a fake or a service, without the race a port that was
// reserved and let go has (plugins#2596).
//
// The helpers this replaces bound 127.0.0.1:0, read the port back, closed
// the listener and handed the number to something that binds it later.
// Between the close and that bind any other :0 listener — in this test
// process, or anywhere on the machine — can take the port, so the bind that
// follows finds it taken and fails with EADDRINUSE.
//
// Three ways out, and all of them are here:
//   - listenFree(server): the server the test made binds port 0 itself. The
//     kernel hands the port to the socket that will hold it, so the port is
//     never free and nobody else can take it.
//   - startOnFreePort(start): the service binds the port itself, so a port
//     is reserved first and the bind that follows is tried again on another
//     port when it finds the one it was given taken.
//   - startOnPort(port, start): the port was held until a moment ago and is
//     free again now, so the bind that follows waits for it instead of
//     giving up on it.
import net from "node:net";

// freePort gives back a port the kernel handed out a moment ago on
// 127.0.0.1. Nothing keeps it: see the note above.
export async function freePort(host = "127.0.0.1") {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve(undefined));
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(() => resolve(undefined)));
  return port;
}

// freePorts gives back `count` ports that were all held at the same moment,
// so no two of them are the same. Two freePort calls in a row can be handed
// one port twice: the first is let go before the second is asked for, and
// the kernel may pick it again (plugins#2786). Nothing keeps these ports
// either.
export async function freePorts(count, host = "127.0.0.1") {
  const servers = [];
  try {
    for (let i = 0; i < count; i++) {
      const server = net.createServer();
      servers.push(server);
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, host, () => resolve(undefined));
      });
    }
    return servers.map((server) => server.address().port);
  } finally {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(() => resolve(undefined)))));
  }
}

// listenFree binds a server the test made on a port the kernel gives it, and
// gives back that port. The port belongs to that socket from the first
// moment: there is no window in which another :0 listener can take it.
export async function listenFree(server, host = "127.0.0.1") {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve(undefined));
  });
  return server.address().port;
}

// startOnFreePort runs start(port) on a port that was free a moment ago and
// tries another port when the one it was given was taken in between.
// `taken` says which error means that; the default is Node's and Bun's
// EADDRINUSE.
export async function startOnFreePort(
  start,
  { attempts = 5, taken = (error) => error?.code === "EADDRINUSE" } = {},
) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const port = await freePort();
    try {
      return { port, value: await start(port) };
    } catch (error) {
      if (!taken(error)) throw error;
      last = error;
    }
  }
  throw last;
}

// startOnPort runs start(port) on a port that was held until a moment ago:
// the bind that follows waits for the port to be free again, since another
// :0 listener may have taken it in between. The port stays the same — it is
// the one the caller asked for.
export async function startOnPort(
  port,
  start,
  { attempts = 20, waitMs = 50, taken = (error) => error?.code === "EADDRINUSE" } = {},
) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return { port, value: await start(port) };
    } catch (error) {
      if (!taken(error)) throw error;
      last = error;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  throw last;
}
