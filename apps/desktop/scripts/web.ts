// The GUI in a plain browser, over the in-page mock engine. For agents and UI work:
//   bun run gui:web  →  http://localhost:5178/?mock=flaky&screen=essentials&speed=1
import { join } from 'node:path';
import './build.ts';

const dir = join(import.meta.dir, '..', 'dist', 'renderer');
const port = Number(process.env.PORT ?? 5178);
Bun.serve({
  port,
  hostname: '127.0.0.1',
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const file = Bun.file(join(dir, path === '/' ? 'index.html' : path.replace(/^\/+/, '').replace(/\.\./g, '')));
    return (await file.exists()) ? new Response(file) : new Response('not found', { status: 404 });
  },
});
console.log(`maclab GUI (mock) at http://127.0.0.1:${port}/?mock=fresh`);
