// How the renderer reaches the engine: through Electron's preload bridge, or —
// in a plain browser (bun run gui:web) — an in-page engine over the mock Mac.
import { Engine, type Intent, type ViewState } from '@maclab/core';
import { createMock, SCENARIOS, type MockSystem } from '@maclab/mock';

export interface DevInfo {
  facts: Record<string, unknown>;
  scenarios: string[];
  scenario: string | null;
}

export interface Client {
  subscribe(cb: (v: ViewState) => void): () => void;
  dispatch(i: Intent): Promise<void>;
  dev: {
    info(): Promise<DevInfo | null>;
    setFact(key: string, value: unknown): Promise<void>;
    setScenario(name: string): Promise<void>;
    onFacts(cb: (facts: Record<string, unknown>) => void): () => void;
  };
}

declare global {
  interface Window {
    maclab?: Client;
  }
}

function inPageClient(): Client {
  const params = new URLSearchParams(location.search);
  let name = params.get('mock') || 'fresh';
  let mock: MockSystem;
  let engine: Engine;
  const viewSubs = new Set<(v: ViewState) => void>();
  const factSubs = new Set<(f: Record<string, unknown>) => void>();
  let unsub: (() => void) | null = null;

  const boot = async () => {
    engine?.stop();
    unsub?.();
    const speed = params.get('speed');
    mock = createMock(name, speed !== null ? { speed: Number(speed) } : {});
    engine = new Engine(mock, { scenario: name });
    engine.subscribe((v) => viewSubs.forEach((f) => f(v)));
    unsub = mock.onChange(() => factSubs.forEach((f) => f({ ...mock.facts })));
    await engine.start();
    const screen = params.get('screen');
    if (screen) await engine.dispatch({ type: 'goto', screen: screen as ViewState['screen'] });
  };
  const ready = boot();

  return {
    subscribe(cb) {
      viewSubs.add(cb);
      void ready.then(() => cb(engine.view()));
      return () => viewSubs.delete(cb);
    },
    dispatch: async (i) => {
      await ready;
      return engine.dispatch(i);
    },
    dev: {
      info: async () => ({ facts: { ...mock.facts }, scenarios: Object.keys(SCENARIOS), scenario: name }),
      setFact: async (k, v) => {
        mock.setFact(k as never, v as never);
        await engine.dispatch({ type: 'refresh' });
      },
      setScenario: async (n) => {
        name = n;
        await boot();
      },
      onFacts(cb) {
        factSubs.add(cb);
        return () => factSubs.delete(cb);
      },
    },
  };
}

export const client: Client = window.maclab ?? inPageClient();
