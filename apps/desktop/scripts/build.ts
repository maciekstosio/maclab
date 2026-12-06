// Builds everything Electron loads into dist/: main, preload, renderer, and the TUI.
import { cp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const dist = join(root, 'dist');
await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, 'renderer'), { recursive: true });

// Ink's devtools are only loaded with DEV=true; Bun hoists the import, so point it at an empty module.
const stubDevtools: import('bun').BunPlugin = {
  name: 'stub-react-devtools',
  setup(b) {
    b.onResolve({ filter: /^react-devtools-core$/ }, () => ({ path: 'react-devtools-core', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default { initialize() {}, connectToDevTools() {} };', loader: 'js' }));
  },
};

async function build(opts: Parameters<typeof Bun.build>[0]) {
  const r = await Bun.build(opts);
  if (!r.success) {
    for (const l of r.logs) console.error(l);
    process.exit(1);
  }
}

await build({ entrypoints: [join(root, 'src/main.ts')], outdir: dist, naming: 'main.cjs', target: 'node', format: 'cjs', external: ['electron'] });
await build({ entrypoints: [join(root, 'src/preload.ts')], outdir: dist, naming: 'preload.cjs', target: 'node', format: 'cjs', external: ['electron'] });
await build({ entrypoints: [join(root, 'src/renderer/index.tsx')], outdir: join(dist, 'renderer'), naming: 'index.js', target: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' }, minify: true });
// The TUI runs on Electron's own Node (ELECTRON_RUN_AS_NODE=1), so a vanilla Mac needs nothing else.
await build({ entrypoints: [join(root, '../tui/src/main.tsx')], outdir: dist, naming: 'tui.mjs', target: 'node', format: 'esm', plugins: [stubDevtools], define: { 'process.env.NODE_ENV': '"production"' } });
for (const f of ['index.html', 'styles.css']) await cp(join(root, 'src/renderer', f), join(dist, 'renderer', f));
console.log('built', dist);
