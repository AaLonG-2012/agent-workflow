import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Workflow } from '@agent-workflow/core';

export interface AwfDatabaseOptions {
  dataDir: string;
}

export class AwfDatabase {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly dbPath: string;

  constructor(options: AwfDatabaseOptions) {
    this.dataDir = options.dataDir;
    mkdirSync(this.dataDir, { recursive: true });
    this.dbPath = path.join(this.dataDir, 'awf.sqlite');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS workflows (
        workflow_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        name TEXT NOT NULL,
        definition_json TEXT NOT NULL,
        definition_digest TEXT NOT NULL,
        format_version TEXT NOT NULL DEFAULT 'agent-workflow/v1',
        source_path TEXT,
        step_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        PRIMARY KEY (workflow_id, version)
      );

      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        workflow_version INTEGER NOT NULL,
        definition_digest TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        params_json TEXT NOT NULL,
        status TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0,
        current_step_id TEXT,
        summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        ended_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_workflow ON runs(workflow_id, workflow_version);

      CREATE TABLE IF NOT EXISTS step_runs (
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL,
        inputs_json TEXT NOT NULL DEFAULT '{}',
        outputs_json TEXT NOT NULL DEFAULT '{}',
        evidence_json TEXT NOT NULL DEFAULT '[]',
        outcome_note TEXT,
        error TEXT,
        units_total INTEGER NOT NULL DEFAULT 0,
        units_done INTEGER NOT NULL DEFAULT 0,
        units_failed INTEGER NOT NULL DEFAULT 0,
        units_skipped INTEGER NOT NULL DEFAULT 0,
        condition_result TEXT,
        gate_round INTEGER NOT NULL DEFAULT 0,
        gate_verdict TEXT,
        blocked_reason_code TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        ended_at TEXT,
        PRIMARY KEY (run_id, step_id)
      );

      CREATE TABLE IF NOT EXISTS step_attempts (
        attempt_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        attempt_no INTEGER NOT NULL,
        actor_id TEXT NOT NULL,
        status TEXT NOT NULL,
        lease_token TEXT,
        fencing_token INTEGER,
        strategy TEXT,
        error TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        UNIQUE(run_id, step_id, attempt_no)
      );
      CREATE INDEX IF NOT EXISTS idx_step_attempts ON step_attempts(run_id, step_id, attempt_no);

      CREATE TABLE IF NOT EXISTS work_items (
        item_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        item_key TEXT NOT NULL,
        status TEXT NOT NULL,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        output_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL,
        UNIQUE(run_id, step_id, item_key)
      );
      CREATE INDEX IF NOT EXISTS idx_work_items ON work_items(run_id, step_id, status);

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id, seq);

      CREATE TABLE IF NOT EXISTS leases (
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        lease_token TEXT NOT NULL,
        fencing_token INTEGER NOT NULL,
        owner_id TEXT NOT NULL,
        heartbeat_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (run_id, step_id)
      );

      CREATE TABLE IF NOT EXISTS artifacts (
        artifact_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        step_id TEXT,
        kind TEXT NOT NULL,
        uri TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_artifacts_run ON artifacts(run_id);

      CREATE TABLE IF NOT EXISTS agent_sessions (
        session_id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        client TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
    `);

    // Keep old local databases usable while moving workflow metadata out of the JSON blob.
    this.ensureColumn('workflows', 'format_version', "TEXT NOT NULL DEFAULT 'agent-workflow/v1'");
    this.ensureColumn('workflows', 'source_path', 'TEXT');
    this.ensureColumn('workflows', 'step_count', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('workflows', 'imported_at', 'TEXT');
    this.ensureColumn('runs', 'title', "TEXT NOT NULL DEFAULT ''");
    this.db.exec(`
      UPDATE runs
      SET title = summary
      WHERE title = '' AND summary != ''
        AND status IN ('running', 'queued', 'paused', 'blocked')
    `);
    this.ensureColumn('step_runs', 'outcome_note', 'TEXT');
    this.ensureColumn('step_runs', 'units_total', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('step_runs', 'units_done', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('step_runs', 'units_failed', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('step_runs', 'units_skipped', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('step_runs', 'condition_result', 'TEXT');
    this.ensureColumn('step_runs', 'gate_round', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('step_runs', 'gate_verdict', 'TEXT');
    this.ensureColumn('step_runs', 'blocked_reason_code', 'TEXT');
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some((item) => item.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  close(): void {
    this.db.close();
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  upsertWorkflow(workflow: Workflow, digest: string, sourcePath?: string): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO workflows (
        workflow_id, version, name, definition_json, definition_digest,
        format_version, source_path, step_count, created_at, imported_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(workflow_id, version) DO UPDATE SET
        name = excluded.name,
        definition_json = excluded.definition_json,
        definition_digest = excluded.definition_digest,
        format_version = excluded.format_version,
        source_path = COALESCE(excluded.source_path, workflows.source_path),
        step_count = excluded.step_count,
        imported_at = excluded.imported_at
    `).run(
      workflow.id,
      workflow.version,
      workflow.name,
      JSON.stringify(workflow),
      digest,
      workflow.format,
      sourcePath ?? null,
      workflow.steps.length,
      now,
      now,
    );
  }

  getWorkflow(workflowId: string, version?: number): { workflow: Workflow; digest: string; sourcePath: string | null } | null {
    const row = version === undefined
      ? this.db.prepare('SELECT definition_json, definition_digest, source_path FROM workflows WHERE workflow_id = ? ORDER BY version DESC LIMIT 1').get(workflowId) as { definition_json: string; definition_digest: string; source_path: string | null } | undefined
      : this.db.prepare('SELECT definition_json, definition_digest, source_path FROM workflows WHERE workflow_id = ? AND version = ?').get(workflowId, version) as { definition_json: string; definition_digest: string; source_path: string | null } | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.definition_json) as Workflow & { _sourcePath?: string | null };
    const sourcePath = row.source_path ?? parsed._sourcePath ?? null;
    delete parsed._sourcePath;
    return { workflow: parsed, digest: row.definition_digest, sourcePath };
  }

  listWorkflows(): Array<{ workflow: Workflow; digest: string; sourcePath: string | null }> {
    const rows = this.db.prepare('SELECT definition_json, definition_digest, source_path FROM workflows ORDER BY workflow_id, version DESC').all() as Array<{
      definition_json: string;
      definition_digest: string;
      source_path: string | null;
    }>;
    const seen = new Set<string>();
    const result: Array<{ workflow: Workflow; digest: string; sourcePath: string | null }> = [];
    for (const row of rows) {
      const parsed = JSON.parse(row.definition_json) as Workflow & { _sourcePath?: string | null };
      if (seen.has(parsed.id)) continue;
      seen.add(parsed.id);
      const sourcePath = row.source_path ?? parsed._sourcePath ?? null;
      delete parsed._sourcePath;
      result.push({ workflow: parsed, digest: row.definition_digest, sourcePath });
    }
    return result;
  }

  insertStepAttempt(input: {
    runId: string;
    stepId: string;
    attemptNo: number;
    actorId: string;
    leaseToken: string;
    fencingToken: number;
    strategy?: string;
  }): string {
    const attemptId = `att_${randomUUID().replaceAll('-', '').slice(0, 18)}`;
    this.db.prepare(`
      INSERT INTO step_attempts (
        attempt_id, run_id, step_id, attempt_no, actor_id, status,
        lease_token, fencing_token, strategy, started_at
      ) VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)
      ON CONFLICT(run_id, step_id, attempt_no) DO UPDATE SET
        actor_id = excluded.actor_id,
        status = 'running',
        lease_token = excluded.lease_token,
        fencing_token = excluded.fencing_token,
        strategy = excluded.strategy,
        error = NULL,
        started_at = excluded.started_at,
        ended_at = NULL
    `).run(
      attemptId,
      input.runId,
      input.stepId,
      input.attemptNo,
      input.actorId,
      input.leaseToken,
      input.fencingToken,
      input.strategy ?? null,
      new Date().toISOString(),
    );
    return attemptId;
  }

  finishLatestStepAttempt(runId: string, stepId: string, status: string, error?: string | null): void {
    const row = this.db.prepare('SELECT MAX(attempt_no) AS attempt_no FROM step_attempts WHERE run_id = ? AND step_id = ?').get(runId, stepId) as { attempt_no: number | null } | undefined;
    if (!row?.attempt_no) return;
    this.db.prepare(`
      UPDATE step_attempts SET status = ?, error = ?, ended_at = ?
      WHERE run_id = ? AND step_id = ? AND attempt_no = ?
    `).run(status, error ?? null, new Date().toISOString(), runId, stepId, row.attempt_no);
  }

  listStepAttempts(runId: string, stepId?: string): Array<{
    attemptId: string;
    stepId: string;
    attemptNo: number;
    actorId: string;
    status: string;
    strategy: string | null;
    error: string | null;
    startedAt: string;
    endedAt: string | null;
  }> {
    const rows = (stepId
      ? this.db.prepare('SELECT * FROM step_attempts WHERE run_id = ? AND step_id = ? ORDER BY attempt_no').all(runId, stepId)
      : this.db.prepare('SELECT * FROM step_attempts WHERE run_id = ? ORDER BY started_at, attempt_no').all(runId)) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      attemptId: String(row.attempt_id),
      stepId: String(row.step_id),
      attemptNo: Number(row.attempt_no),
      actorId: String(row.actor_id),
      status: String(row.status),
      strategy: row.strategy === null ? null : String(row.strategy),
      error: row.error === null ? null : String(row.error),
      startedAt: String(row.started_at),
      endedAt: row.ended_at === null ? null : String(row.ended_at),
    }));
  }

  upsertWorkItem(input: {
    runId: string;
    stepId: string;
    itemKey: string;
    status: string;
    error?: string | null;
    output?: unknown;
  }): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO work_items (item_id, run_id, step_id, item_key, status, attempt_count, last_error, output_json, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT(run_id, step_id, item_key) DO UPDATE SET
        status = excluded.status,
        attempt_count = work_items.attempt_count + 1,
        last_error = excluded.last_error,
        output_json = excluded.output_json,
        updated_at = excluded.updated_at
    `).run(
      `item_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
      input.runId,
      input.stepId,
      input.itemKey,
      input.status,
      input.error ?? null,
      JSON.stringify(input.output ?? {}),
      now,
    );
  }

  listWorkItems(runId: string, stepId: string): Array<{ itemKey: string; status: string; attemptCount: number; lastError: string | null; output: unknown }> {
    const rows = this.db.prepare('SELECT item_key, status, attempt_count, last_error, output_json FROM work_items WHERE run_id = ? AND step_id = ? ORDER BY item_key').all(runId, stepId) as Array<{
      item_key: string;
      status: string;
      attempt_count: number;
      last_error: string | null;
      output_json: string;
    }>;
    return rows.map((row) => ({
      itemKey: row.item_key,
      status: row.status,
      attemptCount: row.attempt_count,
      lastError: row.last_error,
      output: JSON.parse(row.output_json) as unknown,
    }));
  }

  appendEvent(runId: string, eventType: string, payload: unknown, actorId: string): number {
    const now = new Date().toISOString();
    const info = this.db.prepare('INSERT INTO events (run_id, event_type, payload_json, actor_id, created_at) VALUES (?, ?, ?, ?, ?)').run(
      runId, eventType, JSON.stringify(payload), actorId, now,
    );
    return Number(info.lastInsertRowid);
  }

  listEvents(runId: string, since = 0, limit = 200): Array<{ seq: number; type: string; payload: unknown; actorId: string; createdAt: string }> {
    const rows = this.db.prepare('SELECT seq, event_type, payload_json, actor_id, created_at FROM events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?').all(runId, since, limit) as Array<{
      seq: number; event_type: string; payload_json: string; actor_id: string; created_at: string;
    }>;
    return rows.map((row) => ({
      seq: row.seq,
      type: row.event_type,
      payload: JSON.parse(row.payload_json),
      actorId: row.actor_id,
      createdAt: row.created_at,
    }));
  }
}
