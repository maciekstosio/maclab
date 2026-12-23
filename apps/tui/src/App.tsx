import { Box, Text, useApp, useInput } from 'ink';
import { useEffect, useState } from 'react';
import {
  accountNameError,
  agentName,
  AGENT_CHOICES,
  CONNECT_GUIDE,
  DOCTOR_GROUPS,
  PRESETS,
  RUNNERS,
  SCREEN_TITLES,
  SCREEN_WHY,
  type AgentChoice,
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

function StatusIcon({ s, spin, dashboard }: { s: StepStatus; spin: string; dashboard?: boolean }) {
  switch (s.kind) {
    case 'done':
      return s.unavailable ? <Text dimColor>–</Text> : <Text color="green">✔</Text>;
    case 'failed':
      return <Text color="red">✘</Text>;
    case 'missing':
      return dashboard ? <Text color="yellow">!</Text> : <Text>○</Text>;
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
  if (!s.goal && st.detail) return <Text>{st.detail}</Text>;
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

function primaryAction(step: StepView, dashboard: boolean): string | null {
  if (step.managed && step.status.kind !== 'done') return 'unlock';
  if (step.status.kind === 'failed') return 'retry';
  if (step.status.kind === 'done') return step.mode === 'guided' && step.guide ? step.guide.openLabel ?? 'open' : null;
  if (step.mode === 'info') return null;
  if (step.mode === 'guided') return step.guide?.openLabel ?? 'open';
  if (step.mode === 'action') return step.actionLabel ?? 'run';
  if (step.selected !== null) return 'install';
  return dashboard ? 'fix' : 'set up';
}

/** The heading a row is listed under: the Doctor groups by where a step comes from, Packages by kind of work. */
const groupOf = (v: ViewState, s: StepView): string | null => (v.screen === 'doctor' ? (DOCTOR_GROUPS[s.screen] ?? null) : s.group);

/** Packages still to install: ticked, not installed, not managed by admin. */
const toInstall = (v: ViewState) => v.steps.filter((s) => s.selected && s.status.kind !== 'done' && !s.managed);

/** Doctor: "All good" / "2 need attention · 1 managed by admin". Updates: "Everything up to date" / "2 have updates". */
function dashboardSummary(v: ViewState): string {
  if (v.screen === 'packages') {
    const installed = v.steps.filter((s) => s.status.kind === 'done').length;
    const todo = toInstall(v).length;
    const managed = v.steps.filter((s) => s.managed && s.selected && s.status.kind !== 'done').length;
    return [`${installed} installed`, todo ? `${todo} to install` : null, managed ? `${managed} managed by admin` : null].filter(Boolean).join(' · ');
  }
  const open = v.steps.filter((s) => s.status.kind === 'missing' || s.status.kind === 'failed');
  const managed = open.filter((s) => s.managed).length;
  const mine = open.length - managed;
  if (!open.length) return v.screen === 'updates' ? 'Everything up to date' : 'All good';
  const what = v.screen === 'updates' ? `${mine} ${mine === 1 ? 'has' : 'have'} updates` : `${mine} need${mine === 1 ? 's' : ''} attention`;
  return [mine ? what : null, managed ? `${managed} managed by admin` : null].filter(Boolean).join(' · ');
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
          <Text>
            <Text color={i === props.cursor ? 'cyan' : undefined}>
              {i === props.cursor ? '❯ ' : '  '}
              {props.chosen === o.id ? '◉' : '○'} {i + 1}. <Text bold>{o.title}</Text>
            </Text>
            <Text dimColor> — {o.summary}</Text>
          </Text>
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
  // Prompt fields: admin-login has name + password, new-password has password + confirm.
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [name, setName] = useState('');
  const [field, setField] = useState(0);
  const [panel, setPanel] = useState(initialPanel);
  const [psel, setPsel] = useState(0);
  /** The agent account's name being typed (e on the agent screen); null: not editing. */
  const [nameEdit, setNameEdit] = useState<string | null>(null);
  const anyRunning = v.steps.some((s) => s.status.kind === 'running' || s.status.kind === 'checking');
  const spin = useSpinner(anyRunning && interactive);
  const selected = v.steps[Math.min(sel, v.steps.length - 1)];
  const dashboard = v.dashboard.includes(v.screen);
  const dispatch = (i: Parameters<Engine['dispatch']>[0]) => void engine.dispatch(i);

  useEffect(() => {
    setSel(0);
    setShowCmds(false);
  }, [v.screen]);
  // A new prompt (or the same one refused, with an error): start over on its first field.
  useEffect(() => {
    setPw('');
    setConfirm('');
    setName(v.prompt?.kind === 'admin-login' || v.prompt?.kind === 'apple-id' ? v.prompt.name : '');
    setField(0);
  }, [v.prompt]);
  const fields: ('name' | 'pw' | 'confirm')[] =
    v.prompt?.kind === 'admin-login' || v.prompt?.kind === 'apple-id' ? ['name', 'pw'] : v.prompt?.kind === 'new-password' ? ['pw', 'confirm'] : ['pw'];
  const editing = fields[Math.min(field, fields.length - 1)]!;
  const setters = { name: setName, pw: setPw, confirm: setConfirm };

  const presetOpts = (Object.keys(PRESETS) as PresetId[]).map((id) => ({ id, ...PRESETS[id] }));
  const runnerOpts = (Object.keys(RUNNERS) as RunnerId[]).map((id) => ({ id, title: RUNNERS[id].name, summary: RUNNERS[id].summary }));
  const agentOpts = (Object.keys(AGENT_CHOICES) as AgentChoice[]).map((id) => ({ id, ...AGENT_CHOICES[id] }));
  const choiceScreen = v.screen === 'preset' ? presetOpts : v.screen === 'runner' ? runnerOpts : v.screen === 'agent' ? agentOpts : null;
  const managedHere = v.steps.some((s) => s.managed && s.status.kind !== 'done');

  useInput(
    (input, key) => {
      if (v.prompt) {
        const last = field >= fields.length - 1;
        if (key.return && !last) setField((f) => f + 1);
        else if (key.return) {
          dispatch({
            type: 'submitPassword',
            password: pw,
            ...(v.prompt.kind === 'new-password' ? { confirm } : {}),
            ...(v.prompt.kind === 'admin-login' || v.prompt.kind === 'apple-id' ? { name } : {}),
          });
          setPw('');
          setConfirm('');
          setField(0);
        } else if (key.tab || key.upArrow || key.downArrow) setField((f) => (f + (key.upArrow || key.shift ? fields.length - 1 : 1)) % fields.length);
        else if (key.escape) {
          dispatch({ type: 'cancelPrompt' });
          setPw('');
          setConfirm('');
        } else if (key.backspace || key.delete) setters[editing]((p) => p.slice(0, -1));
        else if (input && !key.ctrl && !key.meta) setters[editing]((p) => p + input);
        return;
      }
      if (nameEdit !== null) {
        if (key.return) {
          const name = nameEdit.trim();
          if (!accountNameError(name, v.user)) {
            dispatch({ type: 'nameAgent', name });
            setNameEdit(null);
          }
        } else if (key.escape) setNameEdit(null);
        else if (key.backspace || key.delete) setNameEdit((n) => (n ?? '').slice(0, -1));
        else if (input && !key.ctrl && !key.meta) setNameEdit((n) => (n ?? '') + input.toLowerCase());
        return;
      }
      if (input === 'e' && v.screen === 'agent' && v.role === 'admin' && v.choices.agent === 'create' && !v.busy) {
        setNameEdit(agentName(v.choices));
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
          dispatch(
            v.screen === 'preset'
              ? { type: 'choosePreset', preset: o.id as PresetId }
              : v.screen === 'agent'
                ? { type: 'chooseAgent', agent: o.id as AgentChoice }
                : { type: 'chooseRunner', runner: o.id as RunnerId },
          );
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
        const a = primaryAction(selected, dashboard);
        if (a === 'unlock') dispatch({ type: 'unlock' });
        else if (a === 'retry') dispatch({ type: 'retry', id: selected.id });
        else if (selected.mode === 'guided') dispatch({ type: 'open', id: selected.id });
        else if (a) dispatch({ type: 'runStep', id: selected.id });
      } else if (input === 'a') dispatch({ type: 'applyAll' });
      else if (input === 'r') dispatch({ type: 'refresh' });
      else if (input === 'c') setShowCmds((s) => !s);
      else if (input === 't' && selected?.choice && !selected.managed) {
        // Switch to the next option of the selected row's choice (who logs in after a restart).
        const c = selected.choice;
        const i = c.options.findIndex((o) => o.id === c.value);
        dispatch({ type: 'choose', id: selected.id, value: c.options[(i + 1) % c.options.length]!.id });
      }
      else if (input === 'n') dispatch({ type: 'next' });
      else if (input === 's') dispatch({ type: 'skip' });
      else if (input === 'b') dispatch({ type: 'back' });
      else if (input === 'l' && v.logDir) dispatch({ type: 'openLogs' });
      else if (input === 'u' && managedHere) dispatch({ type: 'unlock' });
      else if (input === 'd') dispatch({ type: 'goto', screen: 'doctor' });
      else if (input === 'p') dispatch({ type: 'goto', screen: 'updates' });
      else if (input === 'k') dispatch({ type: 'goto', screen: 'packages' });
      else if (input === ' ' && selected?.selected != null && selected.status.kind !== 'done') dispatch({ type: 'togglePackage', id: selected.id });
      else if (input === 'w' && !v.flow.includes(v.screen)) dispatch({ type: 'goto', screen: v.flow[0]! });
      else if (input === 'm' && v.managedScreens.length) {
        // Standard user: step through the machine-wide screens, then back into the wizard.
        const i = v.managedScreens.indexOf(v.screen);
        const to = i + 1 < v.managedScreens.length ? v.managedScreens[i + 1]! : v.flow[0]!;
        dispatch({ type: 'goto', screen: to });
      }
    },
    { isActive: interactive },
  );

  const idx = v.flow.indexOf(v.screen);
  const stepsVisible =
    (v.screen !== 'preset' || !!v.choices.preset) && (v.screen !== 'runner' || !!v.choices.runner) && (v.screen !== 'agent' || v.choices.agent === 'create');
  const hasAuto = stepsVisible && (v.screen === 'packages' ? toInstall(v).length > 0 : v.steps.some((s) => s.mode === 'auto' && s.status.kind !== 'done' && !s.managed));
  const applyLabel =
    v.screen === 'preset' ? 'apply' : v.screen === 'runner' ? 'get it' : v.screen === 'agent' ? 'create account' : v.screen === 'doctor' ? 'fix all' : v.screen === 'packages' ? 'install selected' : 'set up all';
  const agentHandoff = v.role === 'admin' && v.choices.agent === 'create';

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box justifyContent="space-between">
        <Text>
          <Text bold color="cyan">maclab</Text>
          <Text dimColor>  {dashboard ? 'dashboard' : idx < 0 ? 'managed by admin' : `${idx + 1}/${v.flow.length}`} </Text>
          <Text bold>{SCREEN_TITLES[v.screen]}</Text>
        </Text>
        {v.mode !== 'real' && (
          <Text backgroundColor="yellow" color="black">
            {' '}
            {v.mode === 'hybrid' ? 'HYBRID — real checks, changes are simulated' : 'TEST — nothing on this Mac is read or changed'}{' '}
          </Text>
        )}
      </Box>
      <Text dimColor>
        {dashboard ? `◉ ${dashboardSummary(v)}` : v.flow.map((s, i) => (i < idx ? '●' : i === idx ? '◉' : '○')).join(' ')}
        {v.role === 'standard' ? `  · standard account${v.unlockedAs ? ` · unlocked as ${v.unlockedAs}` : ''}` : ''}
      </Text>
      <Box marginTop={1}>
        <Text>{SCREEN_WHY[v.screen]}</Text>
      </Box>

      {choiceScreen && (
        <Choice
          options={choiceScreen}
          chosen={(v.screen === 'preset' ? v.choices.preset : v.screen === 'agent' ? v.choices.agent : v.choices.runner) as string | null}
          cursor={choice}
        />
      )}
      {v.screen === 'preset' && (
        <Box borderStyle="round" borderColor="gray" paddingX={1} flexDirection="column">
          <Text bold>ⓘ {presetOpts[choice]!.title}</Text>
          <Text>{presetOpts[choice]!.consequences}</Text>
        </Box>
      )}
      {v.screen === 'agent' && (
        <Box borderStyle="round" borderColor="gray" paddingX={1} flexDirection="column">
          <Text bold>ⓘ {agentOpts[choice % agentOpts.length]!.title}</Text>
          <Text>{agentOpts[choice % agentOpts.length]!.info}</Text>
        </Box>
      )}
      {v.screen === 'agent' && v.role === 'admin' && v.choices.agent === 'create' && (
        <Box flexDirection="column">
          {nameEdit === null ? (
            <Text>
              Account name: <Text bold>{agentName(v.choices)}</Text>
              <Text dimColor>  (e: change)</Text>
            </Text>
          ) : (
            <>
              <Text>
                Account name: <Text inverse>{nameEdit || ' '}</Text>
                <Text dimColor>  enter: use · esc: cancel</Text>
              </Text>
              {accountNameError(nameEdit.trim(), v.user) && nameEdit.trim() !== agentName(v.choices) ? (
                <Text color="red">{accountNameError(nameEdit.trim(), v.user)}</Text>
              ) : null}
            </>
          )}
        </Box>
      )}
      {managedHere && stepsVisible && (
        <Text color="yellow">🔒 Greyed items change the whole Mac, so an administrator manages them. u: unlock</Text>
      )}

      {v.steps.length > 0 && stepsVisible && (
        <Box flexDirection="column" marginTop={1}>
          {v.steps.map((s, i) => (
            <Box key={s.id} flexDirection="column">
              {groupOf(v, s) && (i === 0 || groupOf(v, s) !== groupOf(v, v.steps[i - 1]!)) ? (
                <Text dimColor bold>
                  {'  '}
                  {groupOf(v, s)}
                </Text>
              ) : null}
              <Box>
                <Box flexShrink={0}>
                  <Text color={i === sel ? 'cyan' : undefined}>{i === sel ? '❯ ' : '  '}</Text>
                  {s.selected !== null && s.status.kind === 'missing' ? (
                    <Text color={s.selected ? 'cyan' : undefined} dimColor={!s.selected}>
                      {s.selected ? '☑' : '☐'}
                    </Text>
                  ) : (
                    <StatusIcon s={s.status} spin={spin} dashboard={dashboard} />
                  )}
                  <Text dimColor={s.status.kind === 'done' || s.managed}> {s.title.padEnd(28)} </Text>
                </Box>
                <Box flexShrink={1}>
                  {s.managed && s.status.kind !== 'done' ? <Text dimColor>managed by admin</Text> : <StepState s={s} />}
                  {s.mode === 'guided' && s.status.kind !== 'done' && !dashboard && <Text color="yellow"> (your turn)</Text>}
                </Box>
              </Box>
              {s.choice && !s.managed && (
                <Text>
                  {'      '}
                  <Text dimColor>{s.choice.label}: </Text>
                  {s.choice.options.map((o) => (
                    <Text key={o.id} color={o.id === s.choice!.value ? 'cyan' : undefined} dimColor={o.id !== s.choice!.value}>
                      {o.id === s.choice!.value ? '● ' : '○ '}
                      {o.label}
                      {'  '}
                    </Text>
                  ))}
                  {i === sel ? <Text dimColor>t: switch</Text> : null}
                </Text>
              )}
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
      {v.screen === 'ready' &&
        (agentHandoff ? (
          <Box marginTop={1} flexDirection="column">
            <Text color="green">✔ This Mac's part is done.</Text>
            <Text>
              Now log in as <Text bold>{agentName(v.choices)}</Text> (on this Mac or over Screen Sharing) and open maclab there to finish: the runner,
              Claude and Codex logins, and how to connect your phone.
            </Text>
            <Text dimColor>Press n to finish (this account's maclab then opens on the Doctor), q to quit.</Text>
          </Box>
        ) : (
          <Box marginTop={1}>
            <Text color="green">✔ Ready. Press n to finish: maclab then opens on the Doctor. q quits.</Text>
          </Box>
        ))}

      {v.prompt && (
        <Box marginTop={1} borderStyle="double" borderColor="yellow" paddingX={1} flexDirection="column">
          <Text bold>
            {v.prompt.kind === 'new-password'
              ? `Password for the new "${v.prompt.account}" account`
              : v.prompt.kind === 'admin-login'
                ? 'Unlock with an administrator'
                : v.prompt.kind === 'apple-id'
                  ? 'Sign in to Apple Developer'
                  : v.prompt.kind === 'code'
                    ? 'Two-factor code'
                    : 'Administrator password needed'}
          </Text>
          <Text>
            {v.prompt.kind === 'new-password'
              ? `Choose a password (at least 8 characters). You'll use it to log in as ${v.prompt.account}.`
              : v.prompt.kind === 'admin-login'
                ? `An administrator's name and password, to ${v.prompt.reason}. Kept in memory until you quit.`
                : v.prompt.kind === 'apple-id'
                  ? `xcodes uses your Apple ID to ${v.prompt.reason}. They go straight to xcodes; maclab stores neither.`
                  : v.prompt.kind === 'code'
                    ? `Enter the 6-digit code shown on your iPhone or Mac to ${v.prompt.reason}.`
                    : `maclab needs your password to ${v.prompt.reason}.`}
          </Text>
          {fields.map((f) => (
            <Text key={f} color={f === editing ? 'cyan' : undefined}>
              {f === 'name' ? (v.prompt!.kind === 'apple-id' ? 'Apple ID: ' : 'Name:     ') : f === 'confirm' ? 'Confirm:  ' : v.prompt!.kind === 'code' ? 'Code:     ' : 'Password: '}
              {f === 'name' ? name : v.prompt!.kind === 'code' ? pw : '•'.repeat((f === 'pw' ? pw : confirm).length)}
              {f === editing && <Text color="cyan">▌</Text>}
            </Text>
          ))}
          {v.prompt.error && <Text color="red">{v.prompt.error}</Text>}
          <Text dimColor>
            {fields.length > 1 ? 'tab: next field · ' : ''}enter: {field < fields.length - 1 ? 'next' : 'confirm'} · esc: cancel
            {v.mode !== 'real' ? ` · simulated: ${v.prompt.kind === 'new-password' ? 'nothing is created' : v.prompt.kind === 'code' ? 'any 6 digits work' : 'any password works, "wrong" fails'}` : ''}
          </Text>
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
            v.screen === 'agent' && v.role === 'admin' && v.choices.agent === 'create' ? 'e: name' : null,
            managedHere ? 'u: unlock' : null,
            v.managedScreens.length ? 'm: machine screens' : null,
            hasAuto ? `a: ${applyLabel}` : null,
            'r: refresh',
            stepsVisible && v.steps.length ? 'c: commands' : null,
            selected?.choice && !selected.managed ? 't: switch' : null,
            idx > 0 ? 'b: back' : null,
            v.canSkip ? 's: skip' : null,
            v.canNext ? (v.screen === 'ready' ? 'n: finish' : 'n: next') : null,
            v.screen !== 'doctor' ? 'd: doctor' : null,
            v.screen !== 'updates' ? 'p: updates' : null,
            v.screen !== 'packages' ? 'k: packages' : null,
            v.screen === 'packages' ? 'space: tick' : null,
            !v.flow.includes(v.screen) ? 'w: setup' : null,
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
          This Mac on your tailnet: <Text bold>{v.connect.tailscaleName ?? '(Tailscale address unavailable)'}</Text>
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
