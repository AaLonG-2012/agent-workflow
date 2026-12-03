#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AwfDatabase } from '@agent-workflow/storage';
import { AwfRuntime } from '@agent-workflow/runtime';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '..');
const dataDir = process.env.AWF_DATA_DIR ?? path.join(projectRoot, '.agent-workflow');
const db = new AwfDatabase({ dataDir });
const runtime = new AwfRuntime({ db, workspaceRoot: path.join(dataDir, 'runs') });

const args = process.argv.slice(2);
const command = args[0] ?? 'all';

function importDefinitions() {
  const workflowsDir = path.join(projectRoot, 'workflows');
  const files = fs.readdirSync(workflowsDir).filter((name) => name.endsWith('.workflow.json'));
  for (const file of files) {
    const fullPath = path.join(workflowsDir, file);
    const definition = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    const result = runtime.importWorkflow(definition, fullPath);
    console.log(`workflow ${result.id}@${result.version} ${result.digest}`);
  }
  console.log(`imported ${files.length} workflow definition(s)`);
}

function importRuns() {
  const dshPresets = process.env.DSH_PRESETS_DIR ?? path.join(process.env.USERPROFILE ?? '', '.dsh', 'workflow-presets', 'presets');
  if (!fs.existsSync(dshPresets)) {
    console.log(`skip: ${dshPresets} not found`);
    return;
  }
  let count = 0;
  for (const entry of fs.readdirSync(dshPresets, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const runsDir = path.join(dshPresets, entry.name, 'runs');
    if (!fs.existsSync(runsDir)) continue;
    for (const file of fs.readdirSync(runsDir).filter((f) => f.endsWith('.json'))) {
      const run = JSON.parse(fs.readFileSync(path.join(runsDir, file), 'utf8'));
      const now = new Date().toISOString();
      const createdAt = run.startedAt ?? now;
      const updatedAt = run.updatedAt ?? now;
      const runId = run.id ?? path.basename(file, '.json');
      const exists = db.db.prepare('SELECT 1 FROM runs WHERE run_id = ?').get(runId);
      if (exists) continue;
      db.db.prepare(`
        INSERT INTO runs (
          run_id, workflow_id, workflow_version, definition_digest, params_json,
          status, actor_id, session_id, workspace_id, revision, current_step_id,
          summary, created_at, updated_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
      `).run(
        runId,
        run.workflowId ?? entry.name,
        Number(run.version ?? 1),
        'legacy-import',
        JSON.stringify(run.params ?? {}),
        run.status ?? 'completed',
        'dsh-import',
        run.sessionId ?? '',
        `legacy-${runId}`,
        run.currentStepId ?? null,
        run.summary ?? '',
        createdAt,
        updatedAt,
        run.endedAt ?? null,
      );
      for (const step of run.stepRuns ?? []) {
        db.db.prepare(`
          INSERT INTO step_runs (run_id, step_id, attempt, status, evidence_json, outputs_json, error, created_at, updated_at, ended_at)
          VALUES (?, ?, 1, ?, ?, '{}', ?, ?, ?, ?)
          ON CONFLICT(run_id, step_id) DO UPDATE SET status=excluded.status
        `).run(
          runId,
          step.stepId,
          step.status ?? 'done',
          JSON.stringify(step.evidence ?? []),
          step.note ?? null,
          step.startedAt ?? createdAt,
          step.endedAt ?? updatedAt,
          step.endedAt ?? null,
        );
      }
      for (const log of run.log ?? []) {
        db.db.prepare('INSERT INTO events (run_id, event_type, payload_json, actor_id, created_at) VALUES (?, ?, ?, ?, ?)').run(
          runId,
          `legacy.${log.kind ?? 'log'}`,
          JSON.stringify(log),
          'dsh-import',
          log.at ?? createdAt,
        );
      }
      count += 1;
    }
  }
  console.log(`imported ${count} legacy run(s)`);
}

if (command === 'definitions' || command === 'all') importDefinitions();
if (command === 'runs' || command === 'all') importRuns();
db.close();
