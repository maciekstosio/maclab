import { Box, Text, useApp, useInput } from 'ink';
import { useEffect, useState } from 'react';
import {
  CONNECT_GUIDE,
  PRESETS,
  RUNNERS,
  SCREEN_TITLES,
  SCREEN_WHY,
  type Engine,
  type Override,
  type PresetId,
  type RunnerId,
  type StepStatus,
  type StepView,
  type ViewState,
} from '@maclab/core';

const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

function useEngine(engine: Engine): ViewState {
  const [v, setV] = useState(() => engine.view());
  useEffect(() => engine.subscribe(setV), [engine]);
  return v;
}

function useSpinner(active: boolean): string {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setI((n) => n + 1), 90);
    return () => clearInterval(t);
  }, [active]);
  return SPIN[i % SPIN.length]!;
}

function bar(f: number, width = 20): string {
  const n = Math.round(Math.max(0, Math.min(1, f)) * width);
  return '█'.repeat(n) + '░'.repeat(width - n);
}

function StatusIcon({ s, spin }: { s: StepStatus; spin: string }) {
  switch (s.kind) {
    case 'done':
      return s.unavailable ? <Text dimColor>–</Text> : <Text color="green">✔</Text>;
    case 'failed':
      return <Text color="red">✘</Text>;
    case 'missing':
      return <Text>○</Text>;
    case 'queued':
      return <Text dimColor>·</Text>;
    case 'running':
    case 'checking':
      return <Text color="cyan">{spin}</Text>;
    default:
      return <Text dimColor>?</Text>;
  }
}

/** "now: System sleep is on → Never sleeps", or the result once done. */
function StepState({ s }: { s: StepView }) {
  const st = s.status;
  if (st.kind === 'done' && st.unavailable) return <Text dimColor>not available on this Mac</Text>;
  if (st.kind === 'done') return <Text dimColor>{st.detail}</Text>;
  if (st.kind === 'failed') return <Text color="red">{st.reason}</Text>;
  if (st.kind !== 'missing') return <Text>{statusText(st)}</Text>;
  return (
    <Text>
      {st.detail && <Text dimColor>now: {st.detail} → </Text>}
      {s.goal ?? 'to do'}
    </Text>
  );
}

function statusText(s: StepStatus): string {
  switch (s.kind) {
    case 'done':
      return s.detail;
    case 'missing':
      return s.detail ?? 'not done';
    case 'failed':
      return s.reason;
    case 'queued':
      return 'queued';
    case 'checking':
      return 'checking…';
    case 'running': {
      const word = { downloading: 'downloading', installing: 'installing', applying: 'applying', waiting: 'waiting for you' }[s.phase];
      return s.progress !== undefined ? `${word} ${bar(s.progress)} ${Math.round(s.progress * 100)}%` : `${word}…`;
    }
    default:
      return '';
  }
}

function primaryAction(step: StepView): string | null {
  if (step.status.kind === 'failed') return 'retry';
  if (step.status.kind === 'done') return step.mode === 'guided' && step.guide ? step.guide.openLabel ?? 'open' : null;
  if (step.mode === 'guided') return step.guide?.openLabel ?? 'open';
  if (step.mode === 'action') return step.actionLabel ?? 'run';
  return 'set up';
}

function Choice<T extends string>(props: {
  options: { id: T; title: string; summary: string }[];
  chosen: T | null;
  cursor: number;
}) {
  return (
    <Box flexDirection="column" marginY={1}>
      {props.options.map((o, i) => (
        <Box key={o.id}>
          <Text color={i === props.cursor ? 'cyan' : undefined}>
            {i === props.cursor ? '❯ ' : '  '}
            {props.chosen === o.id ? '◉' : '○'} {i + 1}. <Text bold>{o.title}</Text>
          </Text>
          <Text dimColor> — {o.summary}</Text>
        </Box>
      ))}
    </Box>
  );
}

export function App({ engine, interactive, initialPanel = false }: { engine: Engine; interactive: boolean; initialPanel?: boolean }) {
  const v = useEngine(engine);
  const { exit } = useApp();
  const [sel, setSel] = useState(0);
  const [choice, setChoice] = useState(0);
  const [showCmds, setShowCmds] = useState(false);
  const [pw, setPw] = useState('');
  const [panel, setPanel] = useState(initialPanel);
  const [psel, setPsel] = useState(0);
  const anyRunning = v.steps.some((s) => s.status.kind === 'running' || s.status.kind === 'checking');
  const spin = useSpinner(anyRunning && interactive);
  const selected = v.steps[Math.min(sel, v.steps.length - 1)];
  const dispatch = (i: Parameters<Engine['dispatch']>[0]) => void engine.dispatch(i);

  useEffect(() => {
    setSel(0);
    setShowCmds(false);
  }, [v.screen]);

  const presetOpts = (Object.keys(PRESETS) as PresetId[]).map((id) => ({ id, ...PRESETS[id] }));
  const runnerOpts = (Object.keys(RUNNERS) as RunnerId[]).map((id) => ({ id, title: RUNNERS[id].name, summary: RUNNERS[id].summary }));
  const choiceScreen = v.screen === 'preset' ? presetOpts : v.screen === 'runner' ? runnerOpts : null;

  useInput(
    (input, key) => {
      if (v.prompt) {
        if (key.return) {
          dispatch({ type: 'submitPassword', password: pw });
          setPw('');
        } else if (key.escape) {
          dispatch({ type: 'cancelPrompt' });
          setPw('');
        } else if (key.backspace || key.delete) setPw((p) => p.slice(0, -1));
        else if (input && !key.ctrl && !key.meta) setPw((p) => p + input);
        return;
      }
      if (input === 'q' || (key.ctrl && input === 'c')) {
        engine.stop();
        exit();
        return;
      }
      if (input === 'o' && v.mode !== 'real') {
        setPanel((p) => !p);
        return;
      }
      if (panel) {
        const row = v.allSteps[psel];
        if (key.upArrow) setPsel((i) => Math.max(0, i - 1));
        else if (key.downArrow) setPsel((i) => Math.min(v.allSteps.length - 1, i + 1));
        else if ((key.leftArrow || key.rightArrow) && row) dispatch({ type: 'override', id: row.id, value: cycle(row.override, key.rightArrow ? 1 : -1) });
        else if (input === 'f') dispatch({ type: 'overrideAll', value: 'missing' });
        else if (input === 'x') dispatch({ type: 'overrideAll', value: null });
        else if (input === 'd') dispatch({ type: 'overrideAll', value: 'done' });
        else if (key.escape) setPanel(false);
        return;
      }
      if (choiceScreen && /^[1-9]$/.test(input)) {
        const o = choiceScreen[Number(input) - 1];
        if (o) {
          setChoice(Number(input) - 1);
          dispatch(v.screen === 'preset' ? { type: 'choosePreset', preset: o.id as PresetId } : { type: 'chooseRunner', runner: o.id as RunnerId });
        }
        return;
      }
      if (choiceScreen && (key.leftArrow || key.rightArrow || key.tab)) {
        setChoice((c) => (c + 1) % choiceScreen.length);
        return;
      }
      if (key.upArrow) setSel((s) => Math.max(0, s - 1));
      else if (key.downArrow) setSel((s) => Math.min(v.steps.length - 1, s + 1));
      else if (key.return && selected) {
        const a = primaryAction(selected);
        if (a === 'retry') dispatch({ type: 'retry', id: selected.id });
        else if (selected.mode === 'guided') dispatch({ type: 'open', id: selected.id });
        else if (a) dispatch({ type: 'runStep', id: selected.id });
      } else if (input === 'a') dispatch({ type: 'applyAll' });
      else if (input === 'r') dispatch({ type: 'refresh' });
      else if (input === 'c') setShowCmds((s) => !s);
      else if (input === 'n') dispatch({ type: 'next' });
      else if (input === 's') dispatch({ type: 'skip' });
      else if (input === 'b') dispatch({ type: 'back' });
      else if (input === 'l' && v.logDir) dispatch({ type: 'openLogs' });
    },
    { isActive: interactive },
  );

  const idx = v.flow.indexOf(v.screen);
  const stepsVisible = (v.screen !== 'preset' || !!v.choices.preset) && (v.screen !== 'runner' || !!v.choices.runner);
  const hasAuto = stepsVisible && v.steps.some((s) => s.mode === 'auto' && s.status.kind !== 'done');
  const applyLabel = v.screen === 'preset' ? 'apply' : v.screen === 'runner' ? 'get it' : 'set up all';

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box justifyContent="space-between">
        <Text>
          <Text bold color="cyan">maclab</Text>
          <Text dimColor>  {idx + 1}/{v.flow.length} </Text>
          <Text bold>{SCREEN_TITLES[v.screen]}</Text>
        </Text>
        {v.mode !== 'real' && (
          <Text backgroundColor="yellow" color="black">
            {' '}
            {v.mode === 'hybrid' ? 'HYBRID — real checks, changes are simulated' : 'TEST — nothing on this Mac is read or changed'}{' '}
          </Text>
        )}
      </Box>
      <Text dimColor>{v.flow.map((s, i) => (i < idx ? '●' : i === idx ? '◉' : '○')).join(' ')}</Text>
      <Box marginTop={1}>
        <Text>{SCREEN_WHY[v.screen]}</Text>
      </Box>

      {choiceScreen && (
        <Choice
          options={choiceScreen}
          chosen={(v.screen === 'preset' ? v.choices.preset : v.choices.runner) as string | null}
          cursor={choice}
        />
      )}
      {v.screen === 'preset' && (
        <Box borderStyle="round" borderColor="gray" paddingX={1} flexDirection="column">
          <Text bold>ⓘ {presetOpts[choice]!.title}</Text>
          <Text>{presetOpts[choice]!.consequences}</Text>
        </Box>
      )}

      {v.steps.length > 0 && stepsVisible && (
        <Box flexDirection="column" marginTop={1}>
          {v.steps.map((s, i) => (
            <Box key={s.id}>
              <Text color={i === sel ? 'cyan' : undefined}>{i === sel ? '❯ ' : '  '}</Text>
              <StatusIcon s={s.status} spin={spin} />
              <Text dimColor={s.status.kind === 'done'}> {s.title.padEnd(28)}</Text>
              <StepState s={s} />
              {s.mode === 'guided' && s.status.kind !== 'done' && <Text color="yellow"> (your turn)</Text>}
            </Box>
          ))}
        </Box>
      )}

      {selected && stepsVisible && (
        <Box flexDirection="column" marginTop={1} borderStyle="single" borderColor="gray" paddingX={1}>
          <Text bold>{selected.title}</Text>
          <Text>{selected.why}</Text>
          {selected.guide && selected.status.kind !== 'done' &&
            selected.guide.instructions.map((l, i) => (
              <Text key={i}>
                <Text dimColor>{i + 1}.</Text> {l}
              </Text>
            ))}
          {showCmds &&
            selected.commands.map((c, i) => (
              <Text key={i} color="gray">
                $ {c}
              </Text>
            ))}
          {selected.log.length > 0 &&
            (selected.status.kind === 'running' || selected.status.kind === 'failed') &&
            selected.log.slice(-6).map((l, i) => (
              <Text key={i} dimColor wrap="truncate-end">
                │ {l}
              </Text>
            ))}
        </Box>
      )}

      {v.screen === 'connect' && <Connect v={v} />}
      {v.screen === 'ready' && (
        <Box marginTop={1}>
          <Text color="green">✔ Ready. Press q to quit.</Text>
        </Box>
      )}

      {v.prompt && (
        <Box marginTop={1} borderStyle="double" borderColor="yellow" paddingX={1} flexDirection="column">
          <Text bold>Administrator password needed</Text>
          <Text>maclab needs your password to {v.prompt.reason}.</Text>
          <Text>
            Password: {'•'.repeat(pw.length)}
            <Text color="cyan">▌</Text>
          </Text>
          <Text dimColor>enter: confirm · esc: cancel{v.mode !== 'real' ? ' · simulated: any password works, "wrong" fails' : ''}</Text>
        </Box>
      )}
      {v.message && <Text color="yellow">{v.message}</Text>}
      {v.logDir && v.steps.some((s) => s.status.kind === 'failed') && <Text dimColor>Logs: {v.logDir.replace(/^\/Users\/[^/]+/, '~')}</Text>}
      {panel && <OverridePanel v={v} sel={psel} />}

      <Box marginTop={1}>
        <Text dimColor>
          {[
            stepsVisible && v.steps.length ? '↑↓ select · enter: action' : null,
            choiceScreen ? '1-2 choose' : null,
            hasAuto ? `a: ${applyLabel}` : null,
            'r: refresh',
            stepsVisible && v.steps.length ? 'c: commands' : null,
            idx > 0 ? 'b: back' : null,
            v.canSkip ? 's: skip' : null,
            v.canNext ? 'n: next' : null,
            v.mode !== 'real' ? `o: ${panel ? 'close ' : ''}overrides` : null,
            v.logDir ? 'l: logs' : null,
            'q: quit',
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </Box>
    </Box>
  );
}

function Connect({ v }: { v: ViewState }) {
  const runner = v.choices.runner;
  const g = runner ? CONNECT_GUIDE[runner] : null;
  return (
    <Box flexDirection="column" marginTop={1}>
      <Box borderStyle="round" borderColor="green" paddingX={1} flexDirection="column">
        <Text>
          This Mac on your tailnet: <Text bold>{v.connect.tailscaleName ?? '(Tailscale not connected)'}</Text>
        </Text>
        <Text>
          Address: <Text bold>{v.connect.tailscaleIp ?? '—'}</Text>
        </Text>
      </Box>
      {g ? (
        <>
          <Text bold>Phone</Text>
          {g.phone.map((l, i) => (
            <Text key={i}>
              {i + 1}. {l}
            </Text>
          ))}
          <Text dimColor>App: {g.appStore}</Text>
          <Text bold>Laptop (optional)</Text>
          {g.laptop.map((l, i) => (
            <Text key={i}>
              {i + 1}. {l}
            </Text>
          ))}
        </>
      ) : (
        <Text color="yellow">No runner chosen yet. Go back to the Runner step.</Text>
      )}
      {v.choices.preset === 'secure' && (
        <Text color="yellow">⚠ After a power cut this Mac is unreachable until FileVault is unlocked.</Text>
      )}
    </Box>
  );
}

const CYCLE: (Override | null)[] = [null, 'missing', 'done', 'fail', 'fail-once'];
function cycle(cur: Override | null, d: number): Override | null {
  const i = CYCLE.indexOf(cur);
  return CYCLE[(i + d + CYCLE.length) % CYCLE.length]!;
}

function OverridePanel({ v, sel }: { v: ViewState; sel: number }) {
  return (
    <Box flexDirection="column" marginTop={1} borderStyle="double" borderColor="magenta" paddingX={1}>
      <Text bold>Overrides {v.mode === 'hybrid' ? '(left: what this Mac really says)' : ''}</Text>
      {v.allSteps.map((s, i) => (
        <Box key={s.id}>
          <Text color={i === sel ? 'magenta' : undefined}>{i === sel ? '❯ ' : '  '}</Text>
          <Text>{s.title.padEnd(26)}</Text>
          <Text color={s.real ? (s.real.ok ? 'green' : 'yellow') : 'gray'}>
            {(s.real ? `${s.real.ok ? '✔' : '○'} ${s.real.detail}` : '—').slice(0, 30).padEnd(32)}
          </Text>
          <Text color={s.override ? 'magenta' : 'gray'} wrap="truncate">{`◂ ${s.override ?? 'real'} ▸`}</Text>
        </Box>
      ))}
      <Text dimColor>↑↓ select · ←→ change · f: pretend fresh · d: all done · x: all real · esc/o: close</Text>
    </Box>
  );
}
