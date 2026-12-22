// A minimal filter service for trying the extension out: answers with
// state.json on http://127.0.0.1:8765. Edit that file while it runs.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const folder = new URL('./', import.meta.url);
createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://x');
  try {
    if (pathname !== '/state.json') throw new Error('not found');
    const body = await readFile(new URL('state.json', folder));
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(body);
  } catch {
    response.writeHead(404).end();
  }
}).listen(8765, '127.0.0.1', () => console.log('http://127.0.0.1:8765/state.json'));
