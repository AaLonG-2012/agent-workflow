import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { nextPendingStep, validateWorkflow, workflowDigest, type Workflow, type WorkflowParam } from '@agent-workflow/core';
import { AwfDatabase } from '@agent-workflow/storage';

export interface AwfRuntimeOptions {
  db: AwfDatabase;
  workspaceRoot: string;
  workflowDir?: string;
  actorId?: string;
}

export interface WorkflowSummary {
  id: string;
  name: string;
  version: number;
  digest: string;
  stepCount: number;
  tags: string[];
  category: string;
  sourcePath: string | null;
}

export interface RunView {
  runId: string;
  workflowId: string;
  version: number;
  digest: string;
  title: string;
  status: string;
  params: Record<string, unknown>;
  actorId: string;
  sessionId: string;
  workspaceId: string;
  revision: number;
  currentStepId: string | null;
  summary: string;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
  steps: Array<{
    stepId: string;
    title: string;
    status: string;
    attempt: number;
    unitsTotal: number;
    unitsDone: number;
    unitsFailed: number;
    unitsSkipped: number;
    evidence: unknown[];
    outputs: Record<string, unknown>;
    error: string | null;
  }>;
}

function assertParamValue(param: WorkflowParam, value: unknown): void {
  if (value === undefined || value === null) return;
  switch (param.type) {
    case 'string':
      if (typeof value !== 'string') throw new Error(`参数 ${param.name} 必须是字符串`);
      break;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`参数 ${param.name} 必须是数字`);
      break;
    case 'boolean':
      if (typeof value !== 'boolean') throw new Error(`参数 ${param.name} 必须是布尔值`);
      break;
    case 'json':
      if (typeof value !== 'object') throw new Error(`参数 ${param.name} 必须是对象或数组`);
      break;
    case 'enum':
      if (!param.options.some((option) => option.value === value)) {
        throw new Error(`参数 ${param.name} 不在允许的选项内`);
      }
      break;
    default:
      break;
  }
}

export class AwfRuntime {
  private readonly db: AwfDatabase;
  private readonly workspaceRoot: string;
  private readonly workflowDir?: string;
  private readonly defaultActorId: string;

  constructor(options: AwfRuntimeOptions) {
    this.db = options.db;
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.workflowDir = options.workflowDir ? path.resolve(options.workflowDir) : undefined;
    this.defaultActorId = options.actorId ?? 'local';
    fs.mkdirSync(this.workspaceRoot, { recursive: true });
  }

  importWorkflow(input: unknown, sourcePath?: string): { id: string; version: number; digest: string } {
    const workflow = validateWorkflow(input);
    const digest = workflowDigest(input);
    this.db.transaction(() => this.db.upsertWorkflow(workflow, digest, sourcePath));
    return { id: workflow.id, version: workflow.version, digest };
  }

  syncWorkflowFiles(): { imported: number; failed: number; files: string[]; errors: Array<{ file: string; error: string }> } {
    if (!this.workflowDir || !fs.existsSync(this.workflowDir)) {
      return { imported: 0, failed: 0, files: [], errors: [] };
    }
    const files = fs.readdirSync(this.workflowDir)
      .filter((file) => file.endsWith('.workflow.json'))
      .sort();
    const errors: Array<{ file: string; error: string }> = [];
    let imported = 0;
    for (const file of files) {
      const fullPath = path.join(this.workflowDir, file);
      try {
        this.importWorkflow(JSON.parse(fs.readFileSync(fullPath, 'utf8')), fullPath);
        imported += 1;
      } catch (error) {
        errors.push({ file, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { imported, failed: errors.length, files, errors };
  }

  validateWorkflow(input: unknown): Workflow {
    return validateWorkflow(input);
  }

  listWorkflows(): WorkflowSummary[] {
    return this.db.listWorkflows().map(({ workflow, digest, sourcePath }) => ({
      id: workflow.id,
      name: workflow.name,
      version: workflow.version,
      digest,
      stepCount: workflow.steps.length,
      tags: workflow.tags,
      category: workflow.category,
      sourcePath,
    }));
  }

  getWorkflow(workflowId: string, version?: number): Workflow | null {
    return this.db.getWorkflow(workflowId, version)?.workflow ?? null;
  }

  startRun(input: {
    workflowId: string;
    version?: number;
    params?: Record<string, unknown>;
    actorId?: string;
    sessionId?: string;
    title?: string;
  }): { runId: string; status: string; currentStepId: string | null; workspaceId: string; revision: number } {
    const stored = this.db.getWorkflow(input.workflowId, input.version);
    if (!stored) throw new Error(`Workflow not found: ${input.workflowId}${input.version ? `@${input.version}` : ''}`);

    const workflow = stored.workflow;
    const params = { ...input.params };
    for (const param of workflow.params) {
      if (params[param.name] === undefined && param.default !== undefined) params[param.name] = param.default;
      if (param.required && (params[param.name] === undefined || params[param.name] === '')) {
        throw new Error(`Missing required parameter: ${param.name}`);
      }
      assertParamValue(param, params[param.name]);
    }

    const actorId = input.actorId ?? this.defaultActorId;
    const sessionId = input.sessionId ?? `${actorId}:${randomUUID()}`;
    const title = input.title?.trim() || workflow.name;
    const runId = `run_${randomUUID().replaceAll('-', '').slice(0, 18)}`;
    const workspaceId = runId;
    const now = new Date().toISOString();
    fs.mkdirSync(path.join(this.workspaceRoot, workspaceId, 'workspace'), { recursive: true });

    return this.db.transaction(() => {
      this.db.db.prepare(`
        INSERT INTO runs (
          run_id, workflow_id, workflow_version, definition_digest, title, params_json,
          status, actor_id, session_id, workspace_id, revision, current_step_id,
          summary, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, 0, NULL, '', ?, ?)
      `).run(
        runId,
        workflow.id,
        workflow.version,
        stored.digest,
        title,
        JSON.stringify(params),
        actorId,
        sessionId,
        workspaceId,
        now,
        now,
      );
      this.db.appendEvent(runId, 'run.started', {
        workflowId: workflow.id,
        version: workflow.version,
        digest: stored.digest,
        title,
        params,
        sessionId,
      }, actorId);
      return { runId, status: 'running', currentStepId: null, workspaceId, revision: 0 };
    });
  }

  getRun(runId: string): RunView | null {
    const row = this.db.db.prepare('SELECT * FROM runs WHERE run_id = ?').get(runId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const steps = this.db.db.prepare(`
      SELECT step_id, status, attempt, units_total, units_done, units_failed, units_skipped,
             evidence_json, outputs_json, error
      FROM step_runs WHERE run_id = ? ORDER BY rowid
    `).all(runId) as Array<{
      step_id: string;
      status: string;
      attempt: number;
      units_total: number;
      units_done: number;
      units_failed: number;
      units_skipped: number;
      evidence_json: string;
      outputs_json: string;
      error: string | null;
    }>;
    const stored = this.db.getWorkflow(String(row.workflow_id), Number(row.workflow_version));
    const stepTitles = new Map((stored?.workflow.steps ?? []).map((s) => [s.id, s.title]));
    return {
      runId: String(row.run_id),
      workflowId: String(row.workflow_id),
      version: Number(row.workflow_version),
      digest: String(row.definition_digest),
      title: String(row.title ?? row.summary ?? ''),
      status: String(row.status),
      params: JSON.parse(String(row.params_json)) as Record<string, unknown>,
      actorId: String(row.actor_id),
      sessionId: String(row.session_id),
      workspaceId: String(row.workspace_id),
      revision: Number(row.revision),
      currentStepId: row.current_step_id === null ? null : String(row.current_step_id),
      summary: String(row.summary ?? ''),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      endedAt: row.ended_at === null ? null : String(row.ended_at),
      steps: steps.map((s) => ({
        stepId: s.step_id,
        title: stepTitles.get(s.step_id) ?? s.step_id,
        status: s.status,
        attempt: s.attempt,
        unitsTotal: s.units_total,
        unitsDone: s.units_done,
        unitsFailed: s.units_failed,
        unitsSkipped: s.units_skipped,
        evidence: JSON.parse(s.evidence_json) as unknown[],
        outputs: JSON.parse(s.outputs_json) as Record<string, unknown>,
        error: s.error,
      })),
    };
  }

  listRuns(limit = 50): RunView[] {
    const rows = this.db.db.prepare('SELECT run_id FROM runs ORDER BY created_at DESC LIMIT ?').all(limit) as Array<{ run_id: string }>;
    return rows.map((r) => this.getRun(r.run_id)).filter((r): r is RunView => r !== null);
  }

  nextStep(runId: string): { step: ReturnType<typeof nextPendingStep>; status: string } {
    const run = this.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    const workflow = this.db.getWorkflow(run.workflowId, run.version);
    if (!workflow) throw new Error('Workflow definition missing for run');
    return { step: nextPendingStep(workflow.workflow, run.steps), status: run.status };
  }

  claimStep(input: {
    runId: string;
    stepId: string;
    actorId?: string;
    leaseDurationMs?: number;
  }): { leaseHandle: string; fencingToken: number; step: unknown } {
    const actorId = input.actorId ?? this.defaultActorId;
    const duration = Math.min(Math.max(input.leaseDurationMs ?? 300_000, 10_000), 3_600_000);
    const run = this.getRun(input.runId);
    if (!run) throw new Error(`Run not found: ${input.runId}`);
    if (run.status !== 'running') throw new Error(`Run is not running: ${run.status}`);
    const stored = this.db.getWorkflow(run.workflowId, run.version);
    const step = stored?.workflow.steps.find((s) => s.id === input.stepId);
    if (!step) throw new Error(`Step not found: ${input.stepId}`);

    return this.db.transaction(() => {
      const existing = this.db.db.prepare('SELECT status FROM step_runs WHERE run_id = ? AND step_id = ?').get(input.runId, input.stepId) as { status: string } | undefined;
      if (existing && !['pending', 'running', 'blocked', 'failed'].includes(existing.status)) {
        throw new Error(`Step is already ${existing.status}`);
      }
      const lease = this.db.db.prepare('SELECT fencing_token, owner_id, expires_at FROM leases WHERE run_id = ? AND step_id = ?').get(input.runId, input.stepId) as {
        fencing_token: number; owner_id: string; expires_at: string;
      } | undefined;
      if (lease && lease.owner_id !== actorId && new Date(lease.expires_at).getTime() > Date.now()) {
        throw new Error('Step is leased by another agent');
      }
      const fencingToken = (lease?.fencing_token ?? 0) + 1;
      const leaseHandle = randomUUID();
      const now = new Date();
      const expiresAt = new Date(now.getTime() + duration);
      this.db.db.prepare(`
        INSERT INTO leases (run_id, step_id, lease_token, fencing_token, owner_id, heartbeat_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, step_id) DO UPDATE SET
          lease_token = excluded.lease_token,
          fencing_token = excluded.fencing_token,
          owner_id = excluded.owner_id,
          heartbeat_at = excluded.heartbeat_at,
          expires_at = excluded.expires_at
      `).run(input.runId, input.stepId, leaseHandle, fencingToken, actorId, now.toISOString(), expiresAt.toISOString());

      const attemptedAt = now.toISOString();
      this.db.db.prepare(`
        INSERT INTO step_runs (run_id, step_id, attempt, status, created_at, updated_at)
        VALUES (?, ?, ?, 'running', ?, ?)
        ON CONFLICT(run_id, step_id) DO UPDATE SET
          attempt = CASE WHEN step_runs.status IN ('failed', 'blocked') THEN step_runs.attempt + 1 ELSE step_runs.attempt END,
          status = 'running',
          updated_at = excluded.updated_at,
          error = NULL
      `).run(input.runId, input.stepId, 1, attemptedAt, attemptedAt);

      const attemptRow = this.db.db.prepare('SELECT attempt FROM step_runs WHERE run_id = ? AND step_id = ?').get(input.runId, input.stepId) as { attempt: number };
      this.db.insertStepAttempt({
        runId: input.runId,
        stepId: input.stepId,
        attemptNo: attemptRow.attempt,
        actorId,
        leaseToken: leaseHandle,
        fencingToken,
        strategy: step.execution.mode === 'batch' ? 'batch' : undefined,
      });

      this.db.db.prepare('UPDATE runs SET current_step_id = ?, status = ?, revision = revision + 1, updated_at = ? WHERE run_id = ?')
        .run(input.stepId, 'running', attemptedAt, input.runId);
      this.db.appendEvent(input.runId, 'step.claimed', { stepId: input.stepId, actorId, fencingToken, attempt: attemptRow.attempt }, actorId);
      return { leaseHandle, fencingToken, step };
    });
  }

  completeStep(input: {
    runId: string;
    stepId: string;
    leaseHandle: string;
    fencingToken: number;
    actorId?: string;
    evidence?: unknown[];
    outputs?: Record<string, unknown>;
    note?: string;
  }): { ok: true; revision: number } {
    return this.finishStep(input, 'done');
  }

  failStep(input: {
    runId: string;
    stepId: string;
    leaseHandle: string;
    fencingToken: number;
    actorId?: string;
    error: string;
  }): { ok: true; revision: number } {
    return this.finishStep(input, 'failed', input.error);
  }

  private finishStep(input: {
    runId: string;
    stepId: string;
    leaseHandle: string;
    fencingToken: number;
    actorId?: string;
    evidence?: unknown[];
    outputs?: Record<string, unknown>;
    note?: string;
  }, status: 'done' | 'failed', error?: string): { ok: true; revision: number } {
    const actorId = input.actorId ?? this.defaultActorId;
    return this.db.transaction(() => {
      const lease = this.db.db.prepare('SELECT lease_token, fencing_token, owner_id, expires_at FROM leases WHERE run_id = ? AND step_id = ?').get(input.runId, input.stepId) as {
        lease_token: string; fencing_token: number; owner_id: string; expires_at: string;
      } | undefined;
      if (!lease) throw new Error('No active lease');
      if (lease.lease_token !== input.leaseHandle || lease.fencing_token !== input.fencingToken) {
        throw new Error('Stale lease or fencing token');
      }
      if (lease.owner_id !== actorId) throw new Error('Lease owner mismatch');
      if (new Date(lease.expires_at).getTime() < Date.now()) throw new Error('Lease expired');

      const now = new Date().toISOString();
      const evidence = JSON.stringify(input.evidence ?? []);
      const outputs = JSON.stringify(input.outputs ?? {});
      const result = this.db.db.prepare(`
        UPDATE step_runs
        SET status = ?, evidence_json = ?, outputs_json = ?, outcome_note = ?, error = ?, updated_at = ?, ended_at = ?
        WHERE run_id = ? AND step_id = ?
      `).run(status, evidence, outputs, input.note ?? null, error ?? null, now, now, input.runId, input.stepId);
      if (result.changes === 0) throw new Error(`Step run not found: ${input.stepId}`);
      const units = this.db.db.prepare(`
        SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
          SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped
        FROM work_items WHERE run_id = ? AND step_id = ?
      `).get(input.runId, input.stepId) as { total: number; done: number | null; failed: number | null; skipped: number | null };
      this.db.db.prepare(`
        UPDATE step_runs SET units_total = ?, units_done = ?, units_failed = ?, units_skipped = ?
        WHERE run_id = ? AND step_id = ?
      `).run(units.total, units.done ?? 0, units.failed ?? 0, units.skipped ?? 0, input.runId, input.stepId);
      this.db.finishLatestStepAttempt(input.runId, input.stepId, status, error ?? null);
      this.db.db.prepare('DELETE FROM leases WHERE run_id = ? AND step_id = ?').run(input.runId, input.stepId);
      this.db.db.prepare('UPDATE runs SET current_step_id = NULL, revision = revision + 1, updated_at = ? WHERE run_id = ?').run(now, input.runId);
      this.db.appendEvent(input.runId, status === 'done' ? 'step.completed' : 'step.failed', {
        stepId: input.stepId,
        evidence: input.evidence ?? [],
        outputs: input.outputs ?? {},
        note: input.note,
        error,
      }, actorId);

      const runRow = this.db.db.prepare('SELECT revision FROM runs WHERE run_id = ?').get(input.runId) as { revision: number };
      return { ok: true as const, revision: runRow.revision };
    });
  }

  skipStep(input: {
    runId: string;
    stepId: string;
    actorId?: string;
    reason: string;
  }): { ok: true; revision: number } {
    const actorId = input.actorId ?? this.defaultActorId;
    return this.db.transaction(() => {
      const now = new Date().toISOString();
      const result = this.db.db.prepare(`
        INSERT INTO step_runs (run_id, step_id, attempt, status, evidence_json, outputs_json, error, created_at, updated_at, ended_at)
        VALUES (?, ?, 1, 'skipped', '[]', '{}', ?, ?, ?, ?)
        ON CONFLICT(run_id, step_id) DO UPDATE SET status='skipped', error=excluded.error, updated_at=excluded.updated_at, ended_at=excluded.ended_at
      `).run(input.runId, input.stepId, input.reason, now, now, now);
      if (result.changes === 0) throw new Error(`Step run not found: ${input.stepId}`);
      this.db.db.prepare('UPDATE runs SET revision = revision + 1, updated_at = ? WHERE run_id = ?').run(now, input.runId);
      this.db.appendEvent(input.runId, 'step.skipped', { stepId: input.stepId, reason: input.reason }, actorId);
      const runRow = this.db.db.prepare('SELECT revision FROM runs WHERE run_id = ?').get(input.runId) as { revision: number };
      return { ok: true as const, revision: runRow.revision };
    });
  }

  updateWorkItem(input: {
    runId: string;
    stepId: string;
    itemKey: string;
    status: string;
    actorId?: string;
    error?: string | null;
    output?: unknown;
  }): { ok: true } {
    const actorId = input.actorId ?? this.defaultActorId;
    this.db.upsertWorkItem({
      runId: input.runId,
      stepId: input.stepId,
      itemKey: input.itemKey,
      status: input.status,
      error: input.error,
      output: input.output,
    });
    this.db.appendEvent(input.runId, 'work_item.updated', {
      stepId: input.stepId,
      itemKey: input.itemKey,
      status: input.status,
      error: input.error,
    }, actorId);
    return { ok: true };
  }

  listWorkItems(runId: string, stepId: string): ReturnType<AwfDatabase['listWorkItems']> {
    return this.db.listWorkItems(runId, stepId);
  }

  listStepAttempts(runId: string, stepId?: string): ReturnType<AwfDatabase['listStepAttempts']> {
    return this.db.listStepAttempts(runId, stepId);
  }

  finishRun(input: {
    runId: string;
    actorId?: string;
    status: 'completed' | 'failed' | 'cancelled';
    summary?: string;
  }): { ok: true; revision: number } {
    const actorId = input.actorId ?? this.defaultActorId;
    return this.db.transaction(() => {
      const now = new Date().toISOString();
      const result = this.db.db.prepare(`
        UPDATE runs SET status = ?, summary = ?, current_step_id = NULL, revision = revision + 1, updated_at = ?, ended_at = ?
        WHERE run_id = ?
      `).run(input.status, input.summary ?? '', now, now, input.runId);
      if (result.changes === 0) throw new Error(`Run not found: ${input.runId}`);
      this.db.appendEvent(input.runId, 'run.finished', { status: input.status, summary: input.summary ?? '' }, actorId);
      const row = this.db.db.prepare('SELECT revision FROM runs WHERE run_id = ?').get(input.runId) as { revision: number };
      return { ok: true as const, revision: row.revision };
    });
  }

  resolveRunPath(runId: string, relativePath: string): string {
    const run = this.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    const root = path.resolve(this.workspaceRoot, run.workspaceId, 'workspace');
    const target = path.resolve(root, relativePath);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      throw new Error('Path escapes run workspace');
    }
    return target;
  }

  listEvents(runId: string, since = 0, limit = 200): ReturnType<AwfDatabase['listEvents']> {
    return this.db.listEvents(runId, since, limit);
  }
}
