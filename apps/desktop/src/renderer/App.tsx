import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import {
  AGENT_CHOICES,
  accountNameError,
  agentName,
  CONNECT_GUIDE,
  DOCTOR_GROUPS,
  PRESETS,
  RUNNERS,
  SCREEN_TITLES,
  SCREEN_WHY,
  type AgentChoice,
  type Intent,
  type Override,
  type PresetId,
  type Prompt,
  type RunnerId,
  type StepStatus,
  type StepView,
  type ViewState,
} from '@maclab/core';

interface Bridge {
  subscribe(cb: (v: ViewState) => void): () => void;
  dispatch(i: Intent): Promise<void>;
}
declare global {
  interface Window {
    maclab: Bridge;
  }
}
const client = window.maclab;
const send = (i: Intent) => void client.dispatch(i);

function useView(): ViewState | null {
  const [v, setV] = useState<ViewState | null>(null);
  useEffect(() => client.subscribe(setV), []);
  return v;
}

export function App() {
  const v = useView();
  const [panelOpen, setPanelOpen] = useState(() => new URLSearchParams(location.search).has('panel'));
  if (!v) return <div className="boot">Checking this Mac…</div>;
  const idx = v.flow.indexOf(v.screen);
  const onDashboard = dashboard(v);
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">maclab</div>
        <p className="flow-group first">Dashboard</p>
        <ol className="flow dash-flow">
          {v.dashboard.map((s) => (
            <li key={s} className={s === v.screen ? 'current' : ''}>
              <button type="button" onClick={() => send({ type: 'goto', screen: s })} disabled={v.busy} aria-current={s === v.screen ? 'page' : undefined} data-testid={`nav-${s}`}>
                <span className={`dot ${s}`} aria-hidden />
                {SCREEN_TITLES[s]}
              </button>
            </li>
          ))}
        </ol>
        <p className="flow-group">Setup</p>
        <ol className="flow">
          {v.flow.map((s, i) => (
            <li key={s} className={i === idx ? 'current' : i < idx || (v.setupDone && idx < 0) ? 'past' : ''}>
              <button
                type="button"
                onClick={() => send({ type: 'goto', screen: s })}
                disabled={v.busy}
                aria-current={i === idx ? 'step' : undefined}
                data-testid={`nav-${s}`}
              >
                <span className="dot" aria-hidden />
                {SCREEN_TITLES[s]}
              </button>
            </li>
          ))}
        </ol>
        {v.managedScreens.length > 0 && (
          <>
            <p className="flow-group">Managed by admin</p>
            <ol className="flow managed-flow">
              {v.managedScreens.map((s) => (
                <li key={s} className={s === v.screen ? 'current' : ''}>
                  <button type="button" onClick={() => send({ type: 'goto', screen: s })} disabled={v.busy} aria-current={s === v.screen ? 'step' : undefined} data-testid={`nav-${s}`}>
                    <span className="dot" aria-hidden />
                    {SCREEN_TITLES[s]}
                  </button>
                </li>
              ))}
            </ol>
          </>
        )}
        {v.mode !== 'real' && (
          <button type="button" className="dev-toggle" onClick={() => setPanelOpen((o) => !o)} data-testid="panel-toggle">
            {panelOpen ? 'Hide' : 'Show'} overrides
          </button>
        )}
      </aside>

      <main className="main">
        {v.mode !== 'real' && (
          <div className="mock-banner" role="status" data-testid="mode-banner">
            {v.mode === 'hybrid'
              ? 'HYBRID — checks read this Mac; nothing is changed, installs are simulated'
              : 'TEST — nothing on this Mac is read or changed'}
          </div>
        )}
        <header className="screen-head">
          <p className="eyebrow" data-testid="eyebrow">
            {onDashboard ? 'Dashboard' : idx < 0 ? 'Managed by admin · for this whole Mac' : `Step ${idx + 1} of ${v.flow.length}`}
            {v.role === 'standard' && (idx >= 0 || onDashboard) && ' · your account'}
          </p>
          <h1>{SCREEN_TITLES[v.screen]}</h1>
          <p className="lede">{SCREEN_WHY[v.screen]}</p>
        </header>

        <section className="content">
          <Screen v={v} />
        </section>

        <Footer v={v} />
      </main>

      {panelOpen && v.mode !== 'real' && <OverridePanel v={v} />}
      {v.prompt && <PromptDialog prompt={v.prompt} simulated={v.mode !== 'real'} />}
    </div>
  );
}

function Screen({ v }: { v: ViewState }) {
  if (v.screen === 'preset')
    return (
      <>
        <Choices
          options={(Object.keys(PRESETS) as PresetId[]).map((id) => ({
            id,
            title: PRESETS[id].title,
            summary: PRESETS[id].summary,
            info: PRESETS[id].consequences,
          }))}
          chosen={v.choices.preset}
          onChoose={(id) => send({ type: 'choosePreset', preset: id })}
          disabled={v.busy}
        />
        {v.choices.preset && <Steps v={v} />}
      </>
    );
  if (v.screen === 'runner')
    return (
      <>
        <Choices
          options={(Object.keys(RUNNERS) as RunnerId[]).map((id) => ({
            id,
            title: RUNNERS[id].name,
            summary: RUNNERS[id].summary,
            info: `Installed from github.com/${RUNNERS[id].repo} releases, checksum-verified, and kept up to date by the app itself.`,
          }))}
          chosen={v.choices.runner}
          onChoose={(id) => send({ type: 'chooseRunner', runner: id })}
          disabled={v.busy}
        />
        {v.choices.runner && <Steps v={v} />}
      </>
    );
  if (v.screen === 'agent')
    return (
      <>
        <Choices
          options={(Object.keys(AGENT_CHOICES) as AgentChoice[]).map((id) => ({ id, ...AGENT_CHOICES[id] }))}
          chosen={v.choices.agent}
          onChoose={(id) => send({ type: 'chooseAgent', agent: id })}
          disabled={v.busy}
        />
        {v.choices.agent === 'create' && <AgentName v={v} />}
        {v.choices.agent === 'create' && <Steps v={v} />}
        {v.choices.agent === 'self' && <p className="muted">Next: the runner, logins and pairing, all in this account.</p>}
      </>
    );
  if (v.screen === 'connect') return <Connect v={v} />;
  if (v.screen === 'ready')
    return v.role === 'admin' && v.choices.agent === 'create' ? (
      <div className="ready" data-testid="ready">
        <div className="ready-mark" aria-hidden>
          ✓
        </div>
        <p>
          <strong>This Mac's part is done.</strong> Now log in as <strong>{agentName(v.choices)}</strong>, on this Mac or over Screen Sharing, and open
          maclab there to finish: the runner, Claude and Codex logins, and how to connect your phone.
        </p>
        <p className="muted">This account stays for managing the Mac. Finish, and maclab opens on the Doctor here from now on.</p>
      </div>
    ) : (
      <div className="ready" data-testid="ready">
        <div className="ready-mark" aria-hidden>
          ✓
        </div>
        <p>This Mac is ready. Your runner opens at login, and you can reach it from your phone over Tailscale.</p>
        <p className="muted">Finish, and maclab opens on the Doctor from now on: it checks this Mac is still set up and shows waiting updates.</p>
      </div>
    );
  return <Steps v={v} />;
}

function Choices<T extends string>(props: {
  options: { id: T; title: string; summary: string; info: string }[];
  chosen: T | null;
  onChoose(id: T): void;
  disabled: boolean;
}) {
  return (
    <div className="choices" role="radiogroup">
      {props.options.map((o) => (
        <div key={o.id} className={`choice ${props.chosen === o.id ? 'chosen' : ''}`}>
          <button
            type="button"
            role="radio"
            aria-checked={props.chosen === o.id}
            disabled={props.disabled}
            onClick={() => props.onChoose(o.id)}
            data-testid={`choose-${o.id}`}
          >
            <span className="radio" aria-hidden />
            <span>
              <strong>{o.title}</strong>
              <span className="muted">{o.summary}</span>
            </span>
          </button>
          <Info text={o.info} label={`About ${o.title}`} />
        </div>
      ))}
    </div>
  );
}

function Info({ text, label }: { text: string; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <span className="info" ref={ref}>
      <button type="button" aria-label={label} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        i
      </button>
      {open && (
        <span className="popover" role="tooltip">
          {text}
        </span>
      )}
    </span>
  );
}

function Steps({ v }: { v: ViewState }) {
  const [open, setOpen] = useState<string | null>(null);
  const [cmds, setCmds] = useState(false);
  useEffect(() => setOpen(v.screen === 'tailscale' ? 'tailscale.connected' : null), [v.screen]);
  // Expand a step automatically when it starts running or fails.
  const active = v.steps.find((s) => s.status.kind === 'running' || s.status.kind === 'failed');
  useEffect(() => {
    if (active) setOpen(active.id);
  }, [active?.id, active?.status.kind]);

  return (
    <div className="steps">
      <div className="steps-head">
        <span className="muted" data-testid="steps-summary">{summary(v)}</span>
        <span className="spacer" />
        <label className="toggle">
          <input type="checkbox" checked={cmds} onChange={(e) => setCmds(e.target.checked)} /> Show commands
        </label>
        {v.logDir && (
          <button type="button" className="ghost" onClick={() => send({ type: 'openLogs' })} title={v.logDir} data-testid="open-logs">
            Open logs
          </button>
        )}
        <button type="button" className="ghost" onClick={() => send({ type: 'refresh' })} disabled={v.busy} data-testid="refresh">
          Check again
        </button>
      </div>
      {v.role === 'standard' && v.steps.some((s) => (dashboard(v) ? s.managed && s.status.kind !== 'done' : s.admin || s.managed)) && (
        <div className={`lock ${v.unlockedAs ? 'open' : ''}`} data-testid="lock">
          <span className="lock-icon" aria-hidden>
            {v.unlockedAs ? '🔓' : '🔒'}
          </span>
          {v.unlockedAs ? (
            <span>
              Unlocked: admin changes run as <strong>{v.unlockedAs}</strong> until you quit maclab.
            </span>
          ) : (
            <>
              <span>Greyed items change the whole Mac, so an administrator manages them.</span>
              <span className="spacer" />
              <button type="button" onClick={() => send({ type: 'unlock' })} disabled={v.busy} data-testid="unlock">
                Unlock…
              </button>
            </>
          )}
        </div>
      )}
      <ul>
        {v.steps.map((s, i) => (
          <Fragment key={s.id}>
            {groupOf(v, s) && (i === 0 || groupOf(v, s) !== groupOf(v, v.steps[i - 1]!)) && <li className="step-group">{groupOf(v, s)}</li>}
            <StepRow s={s} dashboard={dashboard(v)} open={open === s.id} cmds={cmds} busy={v.busy} onToggle={() => setOpen(open === s.id ? null : s.id)} />
          </Fragment>
        ))}
      </ul>
    </div>
  );
}

const dashboard = (v: ViewState) => v.dashboard.includes(v.screen);

/** The heading a row is listed under: the Doctor groups by where a step comes from, Packages by kind of work. */
const groupOf = (v: ViewState, s: StepView): string | null => (v.screen === 'doctor' ? (DOCTOR_GROUPS[s.screen] ?? null) : s.group);

/** Packages still to install: ticked, not installed, not managed by admin. */
const toInstall = (v: ViewState) => v.steps.filter((s) => s.selected && s.status.kind !== 'done' && !s.managed);

/** The agent account's name ("agent" unless changed): used once you press Return or leave the field. */
function AgentName({ v }: { v: ViewState }) {
  const current = agentName(v.choices);
  const [name, setName] = useState(current);
  useEffect(() => setName(current), [current]);
  const trimmed = name.trim();
  const error = trimmed === current ? null : accountNameError(trimmed, v.user);
  const commit = () => {
    if (trimmed !== current && !error) send({ type: 'nameAgent', name: trimmed });
  };
  return (
    <label className="agent-name">
      <span>Account name</span>
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value.toLowerCase())}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        disabled={v.busy}
        spellCheck={false}
        autoCapitalize="off"
        aria-invalid={!!error}
        data-testid="agent-name"
      />
      <span className={error ? 'agent-name-error' : 'muted'}>{error ?? 'Its short name; you log in with it. "agent" unless you change it.'}</span>
    </label>
  );
}

function StepRow({ s, dashboard, open, cmds, busy, onToggle }: { s: StepView; dashboard: boolean; open: boolean; cmds: boolean; busy: boolean; onToggle(): void }) {
  const st = s.status;
  const done = st.kind === 'done';
  const na = st.kind === 'done' && !!st.unavailable;
  return (
    <li className={`step ${na ? 'unavailable' : st.kind}${s.managed ? ' managed' : ''}${dashboard ? ' dash' : ''}`} data-testid={`step-${s.id}`}>
      <div className="step-row">
        {s.selected !== null && !done ? (
          <input
            type="checkbox"
            className="step-check"
            checked={s.selected}
            disabled={busy || st.kind === 'running' || st.kind === 'queued'}
            onChange={() => send({ type: 'togglePackage', id: s.id })}
            aria-label={`Install ${s.title}`}
            data-testid={`select-${s.id}`}
          />
        ) : (
          <StatusIcon s={st} />
        )}
        <button type="button" className="step-title" onClick={onToggle} aria-expanded={open}>
          <span className="step-name">
            <strong>{s.title}</strong>
            {s.mode === 'guided' && !dashboard && <span className="tag">you do this</span>}
            {s.mode === 'auto' && s.admin && !s.managed && s.screen !== 'preset' && <span className="tag">asks for password</span>}
          </span>
          <StateLine s={s} />
        </button>
        <span className={`pill ${pillKind(s, dashboard)}`}>{pillText(s, dashboard)}</span>
        <StepAction s={s} busy={busy} dashboard={dashboard} />
      </div>
      {s.choice && !s.managed && (
        <div className="step-choice" data-testid={`choice-${s.id}`}>
          <span>{s.choice.label}</span>
          <span className="segmented" role="radiogroup" aria-label={s.choice.label}>
            {s.choice.options.map((o) => (
              <button
                key={o.id}
                type="button"
                role="radio"
                aria-checked={o.id === s.choice!.value}
                className={o.id === s.choice!.value ? 'on' : ''}
                disabled={busy}
                onClick={() => send({ type: 'choose', id: s.id, value: o.id })}
              >
                {o.label}
              </button>
            ))}
          </span>
        </div>
      )}
      {st.kind === 'running' && st.progress !== undefined && (
        <div className="progress" role="progressbar" aria-valuenow={Math.round(st.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
          <div style={{ width: `${st.progress * 100}%` }} />
        </div>
      )}
      {(open || cmds) && (
        <div className="step-body">
          {open && <p>{s.why}</p>}
          {open && s.guide && !done && (
            <>
              <ol className="instructions">
                {s.guide.instructions.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ol>
              {s.guide.media && <div className="media"><img src={s.guide.media} alt="" /></div>}
            </>
          )}
          {cmds && s.commands.length > 0 && (
            <pre className="commands">{s.commands.map((c) => `$ ${c}`).join('\n')}</pre>
          )}
          {open && s.log.length > 0 && <pre className="log">{s.log.slice(-12).join('\n')}</pre>}
        </div>
      )}
    </li>
  );
}

function StepAction({ s, busy, dashboard }: { s: StepView; busy: boolean; dashboard: boolean }) {
  const st = s.status.kind;
  if (s.managed && st !== 'done')
    return (
      <button type="button" onClick={() => send({ type: 'unlock' })} disabled={busy} data-testid={`unlock-${s.id}`}>
        Unlock
      </button>
    );
  if (st === 'failed')
    return (
      <button type="button" onClick={() => send({ type: 'retry', id: s.id })} disabled={busy} data-testid={`retry-${s.id}`}>
        Retry
      </button>
    );
  if (s.mode === 'guided' && s.guide && st !== 'done')
    return (
      <button type="button" onClick={() => send({ type: 'open', id: s.id })} data-testid={`open-${s.id}`}>
        {s.guide.openLabel ?? 'Open'}
      </button>
    );
  if (s.mode === 'action' && st !== 'done')
    return (
      <button type="button" onClick={() => send({ type: 'runStep', id: s.id })} disabled={busy || st === 'running'} data-testid={`run-${s.id}`}>
        {s.actionLabel ?? 'Run'}
      </button>
    );
  // Dashboard: anything maclab sets up itself can be fixed (a package: installed) from its row.
  if (dashboard && s.mode === 'auto' && st === 'missing')
    return (
      <button type="button" onClick={() => send({ type: 'runStep', id: s.id })} disabled={busy} data-testid={`fix-${s.id}`}>
        {s.selected !== null ? 'Install' : 'Fix'}
      </button>
    );
  return null;
}

function StatusIcon({ s }: { s: StepStatus }) {
  const na = s.kind === 'done' && s.unavailable;
  const label = na ? 'Not available' : { done: 'Done', failed: 'Failed', missing: 'To do', running: 'Working', checking: 'Checking', queued: 'Queued', unknown: 'Unknown' }[s.kind];
  return <span className={`icon ${na ? 'unavailable' : s.kind}`} role="img" aria-label={label} />;
}

/** Second line of a step: what the Mac is like now, and what it will be after. */
function StateLine({ s }: { s: StepView }) {
  const st = s.status;
  if (st.kind === 'done' && st.unavailable) return <span className="state">This Mac doesn't have this setting. Nothing to do.</span>;
  if (st.kind === 'done') return <span className="state">{st.detail}</span>;
  if (st.kind === 'failed') return <span className="state bad">{st.reason}</span>;
  if (st.kind === 'running' || st.kind === 'queued' || st.kind === 'checking') return <span className="state">{statusText(st)}</span>;
  const now = st.kind === 'missing' ? st.detail : undefined;
  return (
    <span className="state">
      {now && (
        <>
          <span className="label">Now</span> {now}
        </>
      )}
      {now && s.goal && <span className="arrow" aria-hidden>→</span>}
      {s.goal && (
        <>
          <span className="label">{now ? 'After' : 'Goal'}</span> {s.goal}
        </>
      )}
    </span>
  );
}

function pillKind(s: StepView, dashboard: boolean): string {
  const st = s.status;
  if (s.managed && st.kind !== 'done') return 'muted';
  if (st.kind === 'done') return st.unavailable ? 'muted' : 'ok';
  if (st.kind === 'failed') return 'bad';
  if (st.kind === 'running' || st.kind === 'queued' || st.kind === 'checking') return 'busy';
  if (s.selected === false) return 'muted';
  return dashboard && s.selected === null ? 'warn' : 'todo';
}

function pillText(s: StepView, dashboard: boolean): string {
  const st = s.status;
  if (s.managed && st.kind !== 'done') return 'Managed by admin';
  if (s.selected !== null && st.kind === 'done') return 'Installed';
  if (s.selected !== null && st.kind === 'missing') return s.selected ? 'To install' : 'Not selected';
  if (dashboard && st.kind === 'done') return st.unavailable ? 'Not available' : s.screen === 'updates' ? 'Up to date' : 'OK';
  if (dashboard && st.kind === 'missing') return s.screen === 'updates' ? 'Update available' : 'Needs attention';
  if (st.kind === 'done') return st.unavailable ? 'Not available' : 'Done';
  if (st.kind === 'failed') return 'Failed';
  if (st.kind === 'running') return 'Working';
  if (st.kind === 'queued') return 'Queued';
  if (st.kind === 'checking' || st.kind === 'unknown') return 'Checking';
  return s.mode === 'guided' ? 'Your turn' : s.mode === 'action' ? 'To do' : s.screen === 'preset' ? 'To change' : 'To install';
}

/** Doctor: "All good" / "2 need attention · 1 managed by admin". Updates: "Everything up to date" / "2 have updates". */
function dashboardSummary(v: ViewState): string {
  if (v.steps.some((s) => s.status.kind === 'checking' || s.status.kind === 'unknown')) return 'Checking…';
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

/** "3 to change · 2 already done · 1 not available" (+ the password note on the preset screen). */
function summary(v: ViewState): string {
  if (dashboard(v)) return dashboardSummary(v);
  const na = v.steps.filter((s) => s.status.kind === 'done' && s.status.unavailable).length;
  const done = v.steps.filter((s) => s.status.kind === 'done').length - na;
  const managed = v.steps.filter((s) => s.managed && s.status.kind !== 'done').length;
  const open = v.steps.filter((s) => s.status.kind !== 'done' && !s.managed);
  const mine = open.filter((s) => s.mode !== 'auto').length;
  const auto = open.length - mine;
  const verb = v.screen === 'preset' ? 'to change' : 'to install';
  const parts = [
    auto ? `${auto} ${verb}` : null,
    mine ? `${mine} for you` : null,
    open.length === 0 && !managed ? 'All done' : done ? `${done} already done` : null,
    managed ? `${managed} managed by admin` : null,
    na ? `${na} not available` : null,
  ];
  const admin = v.steps.some((s) => s.admin && s.mode === 'auto' && s.status.kind !== 'done');
  if (v.screen === 'preset' && admin) parts.push('Apply asks for your password once');
  return parts.filter(Boolean).join(' · ');
}

function statusText(s: StepStatus): string {
  switch (s.kind) {
    case 'done':
      return s.detail;
    case 'missing':
      return s.detail ?? 'Not done';
    case 'failed':
      return s.reason;
    case 'queued':
      return 'Queued';
    case 'checking':
      return 'Checking…';
    case 'running': {
      const word = { downloading: 'Downloading', installing: 'Installing', applying: 'Applying', waiting: 'Waiting for you' }[s.phase];
      return s.progress !== undefined ? `${word} · ${Math.round(s.progress * 100)}%` : `${word}…`;
    }
    default:
      return '';
  }
}

function Footer({ v }: { v: ViewState }) {
  const idx = v.flow.indexOf(v.screen);
  if (dashboard(v)) {
    // Doctor: Fix all (what maclab can fix itself). Updates: each row has its own button, nothing runs in bulk.
    const fixable =
      v.screen === 'doctor'
        ? v.steps.filter((s) => s.mode === 'auto' && s.status.kind !== 'done' && !s.managed).length
        : v.screen === 'packages'
          ? toInstall(v).length
          : 0;
    if (!fixable && !v.message) return null;
    return (
      <footer className="footer">
        {v.message && <span className="message">{v.message}</span>}
        <span className="spacer" />
        {fixable > 0 && (
          <button type="button" className="primary" onClick={() => send({ type: 'applyAll' })} disabled={v.busy} data-testid="fix-all">
            {v.busy ? 'Working…' : v.screen === 'packages' ? `Install selected (${fixable})` : `Fix all (${fixable})`}
          </button>
        )}
      </footer>
    );
  }
  const visible =
    (v.screen !== 'preset' || !!v.choices.preset) && (v.screen !== 'runner' || !!v.choices.runner) && (v.screen !== 'agent' || v.choices.agent === 'create');
  const autoTodo = v.steps.filter((s) => s.mode === 'auto' && s.status.kind !== 'done' && !s.managed).length;
  const pending = visible && autoTodo > 0;
  const applyLabel =
    v.screen === 'preset'
      ? `Apply ${autoTodo} change${autoTodo === 1 ? '' : 's'}`
      : v.screen === 'runner'
        ? 'Get it'
        : v.screen === 'agent'
          ? 'Create account'
          : `Install ${autoTodo}`;
  return (
    <footer className="footer">
      {v.message && <span className="message">{v.message}</span>}
      <button type="button" className="ghost" onClick={() => send({ type: 'back' })} disabled={idx === 0 || v.busy} data-testid="back">
        Back
      </button>
      <span className="spacer" />
      {v.canSkip && (
        <button type="button" className="ghost" onClick={() => send({ type: 'skip' })} data-testid="skip">
          Skip
        </button>
      )}
      {pending ? (
        <button type="button" className="primary" onClick={() => send({ type: 'applyAll' })} disabled={v.busy} data-testid="apply">
          {v.busy ? 'Working…' : applyLabel}
        </button>
      ) : v.screen === 'ready' ? (
        <button type="button" className="primary" onClick={() => send({ type: 'next' })} disabled={!v.canNext} data-testid="done">
          Finish
        </button>
      ) : (
        <button type="button" className="primary" onClick={() => send({ type: 'next' })} disabled={!v.canNext} data-testid="next">
          {idx < 0 ? 'Back to setup' : v.screen === 'connect' ? 'Ready!' : 'Next'}
        </button>
      )}
    </footer>
  );
}

function Connect({ v }: { v: ViewState }) {
  const runner = v.choices.runner;
  const g = runner ? CONNECT_GUIDE[runner] : null;
  const qr = useMemo(() => {
    if (!g) return '';
    const q = qrcode(0, 'M');
    q.addData(g.appStore);
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  }, [g]);
  return (
    <div className="connect">
      <div className="card address">
        <div>
          <p className="muted">This Mac on your tailnet</p>
          <p className="big" data-testid="ts-name">
            {v.connect.tailscaleName ?? 'Tailscale address unavailable'}
          </p>
          <p className="mono">{v.connect.tailscaleIp ?? '—'}</p>
        </div>
        {qr && (
          <figure className="qr">
            <div dangerouslySetInnerHTML={{ __html: qr }} />
            <figcaption>Get {runner ? RUNNERS[runner].name : ''} on your phone</figcaption>
          </figure>
        )}
      </div>
      {g ? (
        <div className="columns">
          <div className="card">
            <h2>Phone</h2>
            <ol>
              {g.phone.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ol>
          </div>
          <div className="card">
            <h2>Laptop (optional)</h2>
            <ol>
              {g.laptop.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ol>
          </div>
        </div>
      ) : (
        <p className="warn">No runner chosen yet. Go back to the Runner step.</p>
      )}
      {v.choices.preset === 'secure' && <p className="warn">After a power cut this Mac is unreachable until FileVault is unlocked.</p>}
    </div>
  );
}

function PromptDialog({ prompt, simulated }: { prompt: Prompt; simulated: boolean }) {
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const named = prompt.kind === 'admin-login' || prompt.kind === 'apple-id';
  const [name, setName] = useState(named ? prompt.name : '');
  const first = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  // A refused answer comes back as the same prompt with an error: start the password again.
  useEffect(() => {
    setPw('');
    setConfirm('');
    (named && prompt.name ? password : first).current?.focus();
  }, [prompt]);
  const title =
    prompt.kind === 'new-password'
      ? `Password for "${prompt.account}"`
      : prompt.kind === 'admin-login'
        ? 'Unlock with an administrator'
        : prompt.kind === 'apple-id'
          ? 'Sign in to Apple Developer'
          : prompt.kind === 'code'
            ? 'Two-factor code'
            : 'Administrator password';
  const text =
    prompt.kind === 'new-password'
      ? `Choose a password for the new "${prompt.account}" account (at least 8 characters). You'll use it to log in as ${prompt.account}.`
      : prompt.kind === 'admin-login'
        ? `Enter an administrator's name and password to ${prompt.reason}. maclab keeps them in memory until you quit.`
        : prompt.kind === 'apple-id'
          ? `xcodes uses your Apple ID to ${prompt.reason}. They go straight to xcodes; maclab stores neither.`
          : prompt.kind === 'code'
            ? `Enter the 6-digit code shown on your iPhone or Mac to ${prompt.reason}.`
            : `maclab needs your password to ${prompt.reason}.`;
  return (
    <div className="scrim">
      <form
        className="dialog"
        role="alertdialog"
        aria-labelledby="pw-title"
        onSubmit={(e) => {
          e.preventDefault();
          send({ type: 'submitPassword', password: pw, ...(prompt.kind === 'new-password' ? { confirm } : {}), ...(named ? { name } : {}) });
        }}
      >
        <h2 id="pw-title">{title}</h2>
        <p>{text}</p>
        {named && (
          <input
            ref={first}
            type={prompt.kind === 'apple-id' ? 'email' : 'text'}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label={prompt.kind === 'apple-id' ? 'Apple ID' : 'Administrator name'}
            placeholder={prompt.kind === 'apple-id' ? 'Apple ID (email)' : 'Name'}
            autoComplete="username"
            data-testid="admin-name"
          />
        )}
        {prompt.kind === 'code' ? (
          <input
            ref={first}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            className="code-input"
            value={pw}
            onChange={(e) => setPw(e.target.value.replace(/\D/g, ''))}
            aria-label="Two-factor code"
            placeholder="000000"
            data-testid="password"
          />
        ) : (
          <input
            ref={(el) => {
              password.current = el;
              if (!named) first.current = el;
            }}
            type="password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            aria-label="Password"
            placeholder={prompt.kind === 'password' ? undefined : 'Password'}
            data-testid="password"
          />
        )}
        {prompt.kind === 'new-password' && (
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Confirm password" placeholder="Again, to confirm" data-testid="password-confirm" />
        )}
        {prompt.error && (
          <p className="dialog-error" role="alert" data-testid="prompt-error">
            {prompt.error}
          </p>
        )}
        {simulated && (
          <p className="muted small">
            Simulated: {prompt.kind === 'new-password' ? 'nothing is created.' : prompt.kind === 'code' ? 'any 6 digits work.' : 'any password works; "wrong" fails.'} Nothing is sent anywhere.
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="ghost" onClick={() => send({ type: 'cancelPrompt' })} data-testid="password-cancel">
            Cancel
          </button>
          <button type="submit" className="primary" data-testid="password-ok">
            {prompt.kind === 'admin-login' ? 'Unlock' : prompt.kind === 'apple-id' ? 'Sign in' : prompt.kind === 'code' ? 'Verify' : 'OK'}
          </button>
        </div>
      </form>
    </div>
  );
}

const OVERRIDE_LABELS: Record<Override, string> = { done: 'Done', missing: 'Not done', fail: 'Fail', 'fail-once': 'Fail once' };

function OverridePanel({ v }: { v: ViewState }) {
  const screens = [...new Set([...v.flow, ...v.managedScreens, ...v.dashboard])].filter((s) => v.allSteps.some((x) => x.screen === s));
  return (
    <aside className="dev" aria-label="Overrides">
      <h2>Overrides</h2>
      <p className="muted small">
        {v.mode === 'hybrid' ? 'Left: what this Mac really says. Override any step to try other situations.' : 'Test mode: every step reads its override.'}
      </p>
      <div className="dev-actions">
        <button type="button" onClick={() => send({ type: 'overrideAll', value: 'missing' })} data-testid="pretend-fresh">
          Pretend fresh
        </button>
        <button type="button" onClick={() => send({ type: 'overrideAll', value: 'done' })}>
          All done
        </button>
        {v.mode === 'hybrid' && (
          <button type="button" onClick={() => send({ type: 'overrideAll', value: null })} data-testid="all-real">
            All real
          </button>
        )}
      </div>
      {screens.map((screen) => (
        <section key={screen} className="ov-group">
          <h3>{SCREEN_TITLES[screen]}</h3>
          {v.allSteps
            .filter((s) => s.screen === screen)
            .map((s) => (
              <div key={s.id} className={`ov-row ${s.override ? 'overridden' : ''}`}>
                <span className="ov-title">
                  {s.title}
                  {s.real && (
                    <span className={`ov-real ${s.real.ok ? 'ok' : ''}`} title={s.real.detail}>
                      {s.real.ok ? '✓' : '○'} {s.real.detail}
                    </span>
                  )}
                </span>
                <select
                  aria-label={`Override ${s.title}`}
                  value={s.override ?? ''}
                  disabled={v.busy}
                  onChange={(e) => send({ type: 'override', id: s.id, value: (e.target.value || null) as Override | null })}
                  data-testid={`override-${s.id}`}
                >
                  {v.mode === 'hybrid' && <option value="">Real</option>}
                  {(Object.keys(OVERRIDE_LABELS) as Override[]).map((o) => (
                    <option key={o} value={o}>
                      {OVERRIDE_LABELS[o]}
                    </option>
                  ))}
                </select>
              </div>
            ))}
        </section>
      ))}
    </aside>
  );
}
