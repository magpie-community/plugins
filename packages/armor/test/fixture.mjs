import { once } from "node:events";
import { createServer } from "node:http";

export async function fixture(t, ...replies) {
  const requests = [];
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const received = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(received);
      const reply = replies[requests.length - 1];
      if (reply) {
        await reply(response, received);
      } else {
        response.writeHead(409).end("Unexpected request");
      }
    } catch (error) {
      response.destroy(error);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return { baseURL: `http://127.0.0.1:${server.address().port}/v1`, requests };
}

export function json(status, payload, headers = {}) {
  return (response) => {
    const body = JSON.stringify(payload);
    response.writeHead(status, {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
      ...headers,
    }).end(body);
  };
}
