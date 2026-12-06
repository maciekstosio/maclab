// Electron main process: owns the engine and the System; the window only renders.
import { app, BrowserWindow, ipcMain, nativeTheme, shell } from 'electron';
import { join } from 'node:path';
import { Engine, FLOW, type Intent, type ScreenId, type System } from '@maclab/core';
import { createMock, SCENARIOS, type MockSystem } from '@maclab/mock';
import { NodeSystem } from '@maclab/system-node';

function arg(name: string): string | undefined {
  const argv = process.argv;
  const i = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  const a = argv[i]!;
  if (a.includes('=')) return a.slice(a.indexOf('=') + 1);
  const next = argv[i + 1];
  return next && !next.startsWith('--') ? next : '';
}

const mockArg = arg('mock') ?? process.env.MACLAB_MOCK;
const scenario = mockArg !== undefined ? mockArg || 'fresh' : null;
let sys: System;
let mock: MockSystem | null = null;
let engine: Engine;

function createEngine(name: string | null): void {
  engine?.stop();
  if (name) {
    mock = createMock(name);
    sys = mock;
  } else {
    mock = null;
    // GUI: admin steps use the native macOS password dialog.
    sys = new NodeSystem({ admin: 'osascript' });
  }
  engine = new Engine(sys, { scenario: name });
}

async function boot(win: BrowserWindow, name: string | null, screen?: string): Promise<void> {
  createEngine(name);
  engine.subscribe((v) => {
    if (!win.isDestroyed()) win.webContents.send('maclab:view', v);
  });
  mock?.onChange(() => {
    if (!win.isDestroyed()) win.webContents.send('maclab:facts', mock?.facts);
  });
  await engine.start();
  if (screen && FLOW.includes(screen as ScreenId)) await engine.dispatch({ type: 'goto', screen: screen as ScreenId });
}

app.setName('maclab');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 760,
    minHeight: 560,
    title: 'maclab',
    titleBarStyle: 'hiddenInset',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
    webPreferences: {
      preload: join(app.getAppPath(), 'dist', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  // External links open in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (process.env.MACLAB_DEBUG || process.env.MACLAB_SCREENSHOT) {
    win.webContents.on('console-message', (e) => console.log(`[renderer ${e.level}] ${e.message}`));
    win.webContents.on('preload-error', (_e, p, err) => console.log(`[preload] ${p}: ${err.message}`));
  }

  ipcMain.handle('maclab:dispatch', (_e, intent: Intent) => engine.dispatch(intent));
  ipcMain.handle('maclab:view', () => engine.view());
  ipcMain.handle('maclab:dev', () => (mock ? { facts: mock.facts, scenarios: Object.keys(SCENARIOS), scenario: engine.view().scenario } : null));
  ipcMain.handle('maclab:setFact', (_e, key: string, value: unknown) => {
    if (!mock) return;
    mock.setFact(key as never, value as never);
    void engine.dispatch({ type: 'refresh' });
  });
  ipcMain.handle('maclab:scenario', (_e, name: string) => boot(win, name));

  await boot(win, scenario, arg('screen'));
  await win.loadFile(join(app.getAppPath(), 'dist', 'renderer', 'index.html'));
  if (process.env.MACLAB_SCREENSHOT) {
    // Agents: capture the window once it has rendered, then quit.
    setTimeout(async () => {
      const img = await win.webContents.capturePage();
      const { writeFile } = await import('node:fs/promises');
      await writeFile(process.env.MACLAB_SCREENSHOT!, img.toPNG());
      app.quit();
    }, Number(process.env.MACLAB_SCREENSHOT_DELAY ?? 1200));
  }
});

app.on('window-all-closed', () => {
  engine?.stop();
  app.quit();
});
