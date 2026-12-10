import {useEffect, useMemo, useState} from 'react';

interface RunnerStep {
    id: string;
    title: string;
    status: 'pending' | 'running' | 'passed' | 'failed' | 'stopped';
    durationMs: number | null;
    summary: string | null;
}

interface RunnerState {
    runId: string | null;
    profile: 'ui' | 'full' | null;
    status: 'idle' | 'running' | 'passed' | 'failed' | 'stopped';
    reportPath: string | null;
    coverage: {documented: number; mapped: number; missing: string[]; stale: string[]};
    steps: RunnerStep[];
    logs: string[];
    error: string | null;
}

const EMPTY_STATE: RunnerState = {
    runId: null,
    profile: null,
    status: 'idle',
    reportPath: null,
    coverage: {documented: 0, mapped: 0, missing: [], stale: []},
    steps: [],
    logs: [],
    error: null,
};

function statusClass(status: RunnerState['status'] | RunnerStep['status']): string {
    if (status === 'passed') return 'text-success';
    if (status === 'failed') return 'text-danger';
    if (status === 'running') return 'text-selected';
    if (status === 'stopped') return 'text-warning';
    return 'text-ink-muted';
}

export function FotosTestRunnerPanel() {
    const [state, setState] = useState<RunnerState>(EMPTY_STATE);
    const [requestError, setRequestError] = useState<string | null>(null);

    useEffect(() => {
        let active = true;
        void fetch('/__fotos-tests/status')
            .then(response => response.json())
            .then(value => { if (active) setState(value); })
            .catch(error => { if (active) setRequestError(error instanceof Error ? error.message : String(error)); });
        const events = new EventSource('/__fotos-tests/events');
        events.onmessage = event => {
            if (!active) return;
            try {
                setState(JSON.parse(event.data));
                setRequestError(null);
            } catch (error) {
                setRequestError(error instanceof Error ? error.message : String(error));
            }
        };
        events.onerror = () => { if (active) setRequestError('Runner event stream disconnected'); };
        return () => {
            active = false;
            events.close();
        };
    }, []);

    const recentLogs = useMemo(() => state.logs.slice(-80).join('\n'), [state.logs]);

    const start = async (profile: 'ui' | 'full') => {
        setRequestError(null);
        try {
            const response = await fetch('/__fotos-tests/run', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({profile, baseUrl: `${window.location.origin}/app/`}),
            });
            const value = await response.json();
            if (!response.ok) {
                setRequestError(value.error ?? `Runner returned ${response.status}`);
                return;
            }
            setState(value);
        } catch (error) {
            setRequestError(error instanceof Error ? error.message : String(error));
        }
    };

    const stop = async () => {
        setRequestError(null);
        try {
            const response = await fetch('/__fotos-tests/stop', {method: 'POST'});
            setState(await response.json());
        } catch (error) {
            setRequestError(error instanceof Error ? error.message : String(error));
        }
    };

    const running = state.status === 'running';
    const coverageReady = state.coverage.documented > 0;

    return (
        <section aria-label="Fotos QA runner" className="space-y-3 rounded-lg border border-selected/30 bg-sky-400/[0.04] p-3">
            <div className="flex items-start justify-between gap-3">
                <div>
                    <div className="text-xs font-semibold uppercase tracking-[0.14em] text-selected">Integrated QA runner</div>
                    <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                        Drives fresh desktop and mobile browsers. Full protocol also runs contract tests and real multi-instance sync, sharing, and revocation.
                    </p>
                </div>
                <span className={`shrink-0 text-xs font-semibold uppercase ${statusClass(state.status)}`}>{state.status}</span>
            </div>

            <div className="rounded-md border border-line-subtle bg-field px-2.5 py-2 text-xs text-ink-secondary">
                {coverageReady
                    ? `${state.coverage.mapped}/${state.coverage.documented} PRD flows mapped${state.coverage.missing.length ? ` · missing ${state.coverage.missing.join(', ')}` : ''}`
                    : 'Coverage is checked at protocol start.'}
            </div>

            <div className="flex flex-wrap gap-2">
                <button type="button" disabled={running} onClick={() => { void start('ui'); }} className="min-h-11 rounded-md bg-selected-soft px-3 text-xs font-medium text-selected hover:bg-selected-soft disabled:cursor-not-allowed disabled:opacity-35">
                    Run UI protocol
                </button>
                <button type="button" disabled={running} onClick={() => { void start('full'); }} className="min-h-11 rounded-md bg-accent px-3 text-xs font-medium text-ink-on-accent hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-35">
                    Run full protocol
                </button>
                {running ? (
                    <button type="button" onClick={() => { void stop(); }} className="min-h-11 rounded-md border border-warning/35 px-3 text-xs text-warning hover:bg-warning-soft">
                        Stop
                    </button>
                ) : null}
                {state.reportPath ? (
                    <a href="/__fotos-tests/report" target="_blank" rel="noreferrer" className="flex min-h-11 items-center rounded-md px-3 text-xs text-ink-secondary hover:bg-hover hover:text-ink">
                        Open report
                    </a>
                ) : null}
            </div>

            {state.steps.length > 0 ? (
                <ol className="space-y-1.5">
                    {state.steps.map(step => (
                        <li key={step.id} className="rounded-md border border-line-subtle bg-subtle px-2.5 py-2 text-xs">
                            <div className="flex items-start gap-2">
                                <span className={`w-14 shrink-0 uppercase ${statusClass(step.status)}`}>{step.status}</span>
                                <span className="min-w-0 flex-1 text-ink">{step.title}</span>
                                {step.durationMs !== null ? <span className="shrink-0 tabular-nums text-ink-muted">{(step.durationMs / 1000).toFixed(1)}s</span> : null}
                            </div>
                            {step.summary ? <div className="mt-1 pl-16 text-ink-muted">{step.summary}</div> : null}
                        </li>
                    ))}
                </ol>
            ) : null}

            {requestError || state.error ? <div role="alert" className="rounded-md border border-danger-border bg-danger-soft px-2.5 py-2 text-xs text-danger">{requestError ?? state.error}</div> : null}

            {recentLogs ? (
                <details>
                    <summary className="min-h-11 cursor-pointer py-3 text-xs text-ink-secondary">Protocol log</summary>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-field p-2 text-[11px] leading-relaxed text-ink-muted">{recentLogs}</pre>
                </details>
            ) : null}
        </section>
    );
}
