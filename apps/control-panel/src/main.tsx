import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import './styles.css';

type Status = 'done' | 'running' | 'pending' | 'blocked' | 'failed' | 'cancelled' | 'skipped' | 'completed' | 'queued' | 'paused';

type LiveStep = {
  key: string;
  title: string;
  subtitle: string;
  status: Status;
  statusLabel: string;
  unitsTotal?: number;
  unitsDone?: number;
  unitsFailed?: number;
  unitsSkipped?: number;
};

type LiveRun = {
  key: string;
  title: string;
  workflowName: string;
  status: Status;
  statusLabel: string;
  progress: number;
  completedCount: number;
  totalCount: number;
  currentStepTitle: string;
  startedAt: string;
  updatedAt: string;
  steps: LiveStep[];
};

type WorkflowCard = {
  key: string;
  name: string;
  icon: string;
  summary: string;
  category: string;
  tags: string[];
  skills: string[];
  version: number;
  stepCount: number;
};

type WorkflowDetail = WorkflowCard & {
  description: string;
  whenToUse: string[];
  outputs: string[];
  steps: Array<{
    id: string;
    title: string;
    goal: string;
    phase?: string;
    kind?: string;
    tools: string[];
    skills: string[];
    uses?: Array<{ capability: string; kind?: string; preferred?: string; required?: boolean; purpose?: string; operations?: string[] }>;
    execution?: { mode?: string; batch?: { maxConcurrency?: number; completion?: { requiredRatio?: number } } };
    expectedOutput: string;
    expectedOutputs?: Array<{ name: string; kind: string; path: string; required: boolean }>;
    gate?: { type?: string; criteria?: string[]; onFail?: string; target?: string };
    optionality?: string;
    checkpoint: boolean;
    optional: boolean;
    estMinutes?: number;
  }>;
  params: Array<{
    name: string;
    label: string;
    description: string;
    type?: 'string' | 'number' | 'boolean' | 'json' | 'enum';
    required: boolean;
    default?: unknown;
    placeholder?: string;
    secret?: boolean;
  }>;
};

type Dashboard = { workflows: WorkflowCard[]; live: LiveRun[] };

async function api<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) throw new Error('读取失败');
  return response.json() as Promise<T>;
}

function App() {
  const [page, setPage] = useState<'live' | 'repository'>('live');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try { return localStorage.getItem('awf-theme') === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
  });
  const [dashboard, setDashboard] = useState<Dashboard>({ workflows: [], live: [] });
  const [detail, setDetail] = useState<WorkflowDetail | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('awf-theme', theme); } catch { /* ignore */ }
  }, [theme]);

  useEffect(() => {
    let active = true;
    const load = async (): Promise<void> => {
      try {
        const next = await api<Dashboard>('/api/dashboard');
        if (active) setDashboard(next);
      } catch {
        if (active) setDashboard({ workflows: [], live: [] });
      }
    };
    void load();
    const timer = setInterval(() => void load(), 1500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const eventSource = new EventSource('/api/events?since=0&limit=100');
    eventSource.addEventListener('event', () => {
      void api<Dashboard>('/api/dashboard').then(setDashboard).catch(() => undefined);
    });
    return () => eventSource.close();
  }, []);

  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen]);

  const liveRuns = dashboard.live;

  async function openWorkflow(key: string): Promise<void> {
    try {
      const workflow = await api<WorkflowDetail>(`/api/workflows/${encodeURIComponent(key)}`);
      setDetail(workflow);
      setModalOpen(true);
    } catch {
      setDetail(null);
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">AW</div>
          <div>
            <h1>Agent Workflow</h1>
            <p>工作流实时面板</p>
          </div>
        </div>
        <div className="top-actions">
          <nav className="nav">
            <button className={page === 'live' ? 'active' : ''} onClick={() => setPage('live')}>正在运行</button>
            <button className={page === 'repository' ? 'active' : ''} onClick={() => setPage('repository')}>工作流仓库</button>
          </nav>
          <button className="theme-btn" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} title="切换主题">
            {theme === 'dark' ? '☀' : '☾'}
          </button>
        </div>
      </header>

      {page === 'live' && (
        <main>
          <h2 className="section-title">正在运行</h2>
          <p className="section-sub">{liveRuns.length > 0 ? `${liveRuns.length} 个工作流正在并行运行，各自独立进度。` : '这里只显示正在执行的工作流，不展示历史记录。'}</p>

          {liveRuns.length === 0 ? (
            <section className="live-empty">
              <div className="live-empty-inner">
                <div className="live-orb" />
                <h3>等待工作流启动</h3>
                <p>Agent 启动工作流后，这里会自动出现进度、当前阶段和每一步的状态。</p>
              </div>
            </section>
          ) : (
            <div className="live-grid">
              {liveRuns.map((run) => {
                const current = run.steps.find((step) => step.status === 'running')
                  ?? run.steps.find((step) => step.status === 'pending')
                  ?? null;
                return (
                  <section key={run.key} className="live-card">
                    <div className="live-head">
                      <div>
                        <div className="live-name">{run.title || run.workflowName}</div>
                        <div className="live-meta">{run.workflowName} · {run.statusLabel} · {run.completedCount}/{run.totalCount} 步 · {formatTime(run.startedAt)} 启动</div>
                      </div>
                      <div className="live-pct">{run.progress}<small>%</small></div>
                    </div>
                    <div className="bar"><i style={{ width: `${run.progress}%` }} /></div>
                    <div className="current">
                      <small>当前阶段</small>
                      <div>{current ? current.title : '正在收尾'}</div>
                    </div>
                    <div className="live-steps">
                      {run.steps.map((step) => (
                        <div key={step.key} className={`live-step ${step.status}`}>
                          <div className="dot">{symbol(step.status)}</div>
                          <div>{step.title}</div>
                          <div className="live-badge">
                            {step.unitsTotal ? `${step.unitsDone ?? 0}/${step.unitsTotal}` : step.statusLabel}
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </main>
      )}

      {page === 'repository' && (
        <main>
          <h2 className="section-title">工作流仓库</h2>
          <p className="section-sub">本机已有的常驻工作流。点开查看步骤、标签和所需 Skill。</p>

          <div className="grid cards">
            {dashboard.workflows.map((workflow, index) => (
              <article key={workflow.key} className="card" style={{ animationDelay: `${index * 70}ms` }} onClick={() => void openWorkflow(workflow.key)}>
                <div className="card-top">
                  <div className="card-icon">{workflow.icon || '✦'}</div>
                  <span className="tag">v{workflow.version}</span>
                </div>
                <div className="card-name">{workflow.name}</div>
                <div className="card-summary">{workflow.summary || '暂无说明'}</div>
                <div className="tags">{workflow.tags.slice(0, 5).map((tag) => <span key={tag} className="tag">{tag}</span>)}</div>
                <div className="card-foot">
                  <span>{workflow.stepCount} 步</span>
                  <span>{workflow.skills.length} 个 Skill</span>
                </div>
              </article>
            ))}
          </div>
        </main>
      )}

      {modalOpen && detail && createPortal(
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setModalOpen(false); }}>
          <section className="modal" role="dialog" aria-modal="true">
            <header className="modal-head">
              <div>
                <div className="modal-title"><span>{detail.icon || '✦'}</span>{detail.name}</div>
                <div className="modal-sub">{detail.category || '工作流'} · 版本 {detail.version}</div>
              </div>
              <button className="close-btn" onClick={() => setModalOpen(false)}>×</button>
            </header>

            <div className="modal-body">
              <div className="modal-left">
                <div className="hero">
                  <div className="hero-grid" />
                  <div className="hero-core" />
                  <div className="hero-text">
                    <b>{detail.summary || detail.name}</b>
                    <span>{plainText(markdown(detail.description), 190)}</span>
                  </div>
                </div>

                <div className="metric-row">
                  <div className="metric"><b>{detail.steps.length}</b><span>步骤</span></div>
                  <div className="metric"><b>{detail.skills.length}</b><span>Skill</span></div>
                  <div className="metric"><b>{detail.params.length}</b><span>参数</span></div>
                </div>

                <h3 className="panel-title">执行路径</h3>
                <div className="flow">
                  {detail.steps.map((step, index) => (
                    <div key={step.id} className="flow-step">
                      <div className="flow-num">{String(index + 1).padStart(2, '0')}</div>
                      <div>
                        <div className="flow-title">{step.title}</div>
                        <div className="flow-goal">{step.goal || step.expectedOutput || '暂无说明'}</div>
                        <div className="chips">
                          <span className="chip">{step.id}</span>
                          {step.phase && <span className="chip">阶段 {step.phase}</span>}
                          {step.kind && step.kind !== 'operation' && <span className="chip">{stepKindLabel(step.kind)}</span>}
                          {step.execution?.mode && step.execution.mode !== 'single' && <span className="chip">{executionLabel(step.execution.mode)}</span>}
                          {(step.uses?.length ? step.uses.map((use) => use.preferred || use.capability) : [...step.skills, ...step.tools]).map((label) => <span key={label} className="chip">{label}</span>)}
                          {step.expectedOutputs?.map((output) => <span key={output.name} className="chip">{output.path || output.name}</span>)}
                          {step.gate && <span className="chip">门禁</span>}
                          {step.checkpoint && <span className="chip">检查点</span>}
                          {(step.optionality === 'optional' || step.optional) && <span className="chip">可选</span>}
                          {step.optionality === 'conditional' && <span className="chip">条件执行</span>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <aside className="modal-right">
                <div className="info-block">
                  <h3 className="panel-title">使用的 Skill</h3>
                  <div className="skills">
                    {detail.skills.length ? detail.skills.map((skill) => <span key={skill} className="skill">{skill}</span>) : <span className="muted">无</span>}
                  </div>
                </div>

                <div className="info-block">
                  <h3 className="panel-title">标签</h3>
                  <div className="tags">{detail.tags.map((tag) => <span key={tag} className="tag">{tag}</span>)}</div>
                </div>

                <div className="info-block">
                  <h3 className="panel-title">运行参数</h3>
                  <div className="param-list">
                    {detail.params.map((param) => (
                      <div key={param.name} className="param-item">
                        <div>
                          <b>{param.label || param.name}</b>
                          <span>{param.description || param.name}</span>
                        </div>
                        <div className="param-meta">
                          <span>{paramTypeLabel(param.type)}</span>
                          {param.required && <span>必填</span>}
                          {param.default !== undefined && <span>默认 {String(param.default)}</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="info-block">
                  <h3 className="panel-title">适用场景</h3>
                  <ul className="md-body">{detail.whenToUse.map((item) => <li key={item}>{item}</li>)}</ul>
                </div>

                <div className="info-block">
                  <h3 className="panel-title">工作流说明</h3>
                  <div className="md-body" dangerouslySetInnerHTML={{ __html: markdown(detail.description) }} />
                </div>

                <div className="info-block">
                  <h3 className="panel-title">最终产出</h3>
                  <ul className="md-body">{detail.outputs.map((item) => <li key={item}>{item}</li>)}</ul>
                </div>
              </aside>
            </div>
          </section>
        </div>,
        document.body,
      )}
    </div>
  );
}

function stepKindLabel(kind: string): string {
  switch (kind) {
    case 'collection': return '采集';
    case 'transform': return '处理';
    case 'gate': return '门禁';
    case 'output': return '产出';
    case 'handoff': return '交接';
    case 'review': return '复核';
    default: return '操作';
  }
}

function executionLabel(mode: string): string {
  switch (mode) {
    case 'batch': return '批处理';
    case 'loop': return '循环';
    case 'poll': return '轮询';
    default: return '单次';
  }
}

function paramTypeLabel(type?: string): string {
  switch (type) {
    case 'number': return '数字';
    case 'boolean': return '开关';
    case 'json': return 'JSON';
    case 'enum': return '选项';
    default: return '文本';
  }
}

function markdown(value: string | undefined): string {
  if (!value) return '';
  return DOMPurify.sanitize(marked.parse(value, { async: false }) as string);
}

function plainText(html: string, max: number): string {
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function symbol(status: Status): string {
  if (status === 'done' || status === 'completed') return '✓';
  if (status === 'running') return '●';
  if (status === 'failed') return '!';
  if (status === 'blocked' || status === 'paused') return '·';
  if (status === 'skipped' || status === 'cancelled') return '—';
  return '';
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
}

createRoot(document.getElementById('root')!).render(<App />);
