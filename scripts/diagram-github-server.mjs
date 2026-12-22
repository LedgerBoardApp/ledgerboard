import { createServer } from 'node:http';
import { createGithubBroker, createMemoryGithubStore } from './diagram-github-broker.mjs';

const { Headers, Request, ReadableStream } = globalThis;
const broker = createGithubBroker({
  clientId: process.env.LEDGERBOARD_GITHUB_CLIENT_ID,
  clientSecret: process.env.LEDGERBOARD_GITHUB_CLIENT_SECRET,
  redirectUri: process.env.LEDGERBOARD_GITHUB_REDIRECT_URI,
  origins: process.env.LEDGERBOARD_GITHUB_ORIGINS?.split(',').map((origin) => origin.trim()),
  store: createMemoryGithubStore(),
});

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === 'string') headers.set(name, value);
      else if (Array.isArray(value)) headers.set(name, value.join(', '));
    }
    const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : ReadableStream.from(request);
    const reply = await broker.handle(new Request(url, { method: request.method, headers, body, duplex: 'half' }));
    response.writeHead(reply.status, Object.fromEntries(reply.headers));
    if (reply.body) for await (const chunk of reply.body) response.write(chunk);
    response.end();
  } catch {
    if (!response.headersSent) {
      response.writeHead(502, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'broker-error' }));
    } else response.end();
  }
});

server.listen(Number(process.env.PORT ?? 8788), process.env.HOST ?? '127.0.0.1');
