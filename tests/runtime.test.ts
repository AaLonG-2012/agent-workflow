import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AwfDatabase } from '../packages/storage/src/index.js';
import { AwfRuntime } from '../packages/runtime/src/index.js';

const tempDirs: string[] = [];

function makeRuntime(): { runtime: AwfRuntime; close: () => void } {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awf-test-'));
  tempDirs.push(dataDir);
  const db = new AwfDatabase({ dataDir });
  const runtime = new AwfRuntime({ db, workspaceRoot: path.join(dataDir, 'runs') });
  return {
    runtime,
    close: () => {
      db.close();
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        // Windows may keep SQLite files open briefly; cleanup is best-effort.
      }
    },
  };
}

function sampleWorkflow(id = 'wf_test') {
  return {
    schema: 2,
    id,
    name: '测试工作流',
    version: 1,
    steps: [
      {
        id: 's0',
        title: '第一步',
        goal: '采集',
        expectedOutput: 'a.md',
        instructions: '做 A',
        skills: [],
        tools: [],
        checkpoint: false,
        optional: false,
        dependsOn: [],
      },
      {
        id: 's1',
        title: '第二步',
        goal: '整理',
        expectedOutput: 'b.md',
        instructions: '做 B',
        skills: [],
        tools: [],
        checkpoint: false,
        optional: false,
        dependsOn: ['s0'],
      },
    ],
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows may keep SQLite files open briefly; cleanup is best-effort.
    }
  }
});

describe('runtime', () => {
  it('imports workflows and pins run definitions', () => {
    const { runtime, close } = makeRuntime();
    try {
      const imported = runtime.importWorkflow(sampleWorkflow());
      const run = runtime.startRun({ workflowId: imported.id, title: '测试任务', params: {} });

      expect(run.status).toBe('running');
      expect(runtime.getRun(run.runId)?.title).toBe('测试任务');
      expect(runtime.getRun(run.runId)?.workflowId).toBe('wf_test');
      expect(runtime.nextStep(run.runId).step?.id).toBe('s0');
    } finally {
      close();
    }
  });

  it('uses lease fencing tokens and completes steps', () => {
    const { runtime, close } = makeRuntime();
    try {
      const imported = runtime.importWorkflow(sampleWorkflow());
      const run = runtime.startRun({ workflowId: imported.id, params: {} });

      const claim = runtime.claimStep({ runId: run.runId, stepId: 's0', actorId: 'agent-a' });
      expect(claim.fencingToken).toBe(1);
      expect(() => runtime.claimStep({ runId: run.runId, stepId: 's0', actorId: 'agent-b' })).toThrow(/leased/);

      runtime.completeStep({
        runId: run.runId,
        stepId: 's0',
        leaseHandle: claim.leaseHandle,
        fencingToken: claim.fencingToken,
        actorId: 'agent-a',
        evidence: ['ok'],
        outputs: { file: 'a.md' },
      });

      expect(runtime.nextStep(run.runId).step?.id).toBe('s1');
      expect(() => runtime.completeStep({
        runId: run.runId,
        stepId: 's0',
        leaseHandle: claim.leaseHandle,
        fencingToken: claim.fencingToken,
        actorId: 'agent-a',
      })).toThrow(/No active lease/);
    } finally {
      close();
    }
  });

  it('rejects workspace path escapes', () => {
    const { runtime, close } = makeRuntime();
    try {
      const imported = runtime.importWorkflow(sampleWorkflow());
      const run = runtime.startRun({ workflowId: imported.id, params: {} });

      expect(() => runtime.resolveRunPath(run.runId, '../outside')).toThrow(/escapes/);
      expect(runtime.resolveRunPath(run.runId, 'workspace/a.md')).toContain(path.join(run.workspaceId, 'workspace'));
    } finally {
      close();
    }
  });

  it('preserves attempts and batch work-item progress', () => {
    const { runtime, close } = makeRuntime();
    try {
      const imported = runtime.importWorkflow(sampleWorkflow('wf_attempts'));
      const run = runtime.startRun({ workflowId: imported.id, params: {} });

      const first = runtime.claimStep({ runId: run.runId, stepId: 's0', actorId: 'agent-a' });
      expect(runtime.listStepAttempts(run.runId, 's0')).toHaveLength(1);
      expect(runtime.listStepAttempts(run.runId, 's0')[0]?.status).toBe('running');

      runtime.updateWorkItem({ runId: run.runId, stepId: 's0', itemKey: 'a', status: 'done' });
      runtime.updateWorkItem({ runId: run.runId, stepId: 's0', itemKey: 'b', status: 'failed', error: 'timeout' });

      runtime.completeStep({
        runId: run.runId,
        stepId: 's0',
        leaseHandle: first.leaseHandle,
        fencingToken: first.fencingToken,
        actorId: 'agent-a',
      });

      const attempts = runtime.listStepAttempts(run.runId, 's0');
      expect(attempts[0]?.status).toBe('done');
      const items = runtime.listWorkItems(run.runId, 's0');
      expect(items.map((item) => item.status)).toEqual(['done', 'failed']);

      const secondClaim = runtime.claimStep({ runId: run.runId, stepId: 's1', actorId: 'agent-a' });
      runtime.failStep({
        runId: run.runId,
        stepId: 's1',
        leaseHandle: secondClaim.leaseHandle,
        fencingToken: secondClaim.fencingToken,
        actorId: 'agent-a',
        error: 'rate limit',
      });
      runtime.claimStep({ runId: run.runId, stepId: 's1', actorId: 'agent-a' });
      expect(runtime.listStepAttempts(run.runId, 's1').map((attempt) => attempt.attemptNo)).toEqual([1, 2]);
    } finally {
      close();
    }
  });

  it('validates typed parameters at run start', () => {
    const { runtime, close } = makeRuntime();
    try {
      const imported = runtime.importWorkflow({
        ...sampleWorkflow('wf_typed'),
        params: [
          { name: 'count', type: 'number', required: true },
          { name: 'mode', type: 'enum', options: [{ label: '快', value: 'fast' }, { label: '稳', value: 'safe' }] },
        ],
      });

      expect(() => runtime.startRun({ workflowId: imported.id, params: { count: 'two' } })).toThrow(/数字/);
      expect(() => runtime.startRun({ workflowId: imported.id, params: { count: 2, mode: 'unknown' } })).toThrow(/选项/);
      const run = runtime.startRun({ workflowId: imported.id, params: { count: 2, mode: 'fast' } });
      expect(run.status).toBe('running');
    } finally {
      close();
    }
  });

  it('appends events for replay', () => {
    const { runtime, close } = makeRuntime();
    try {
      const imported = runtime.importWorkflow(sampleWorkflow());
      const run = runtime.startRun({ workflowId: imported.id, params: {} });
      const claim = runtime.claimStep({ runId: run.runId, stepId: 's0', actorId: 'agent-a' });
      runtime.completeStep({
        runId: run.runId,
        stepId: 's0',
        leaseHandle: claim.leaseHandle,
        fencingToken: claim.fencingToken,
        actorId: 'agent-a',
      });

      const events = runtime.listEvents(run.runId);
      expect(events.map((event) => event.type)).toContain('run.started');
      expect(events.map((event) => event.type)).toContain('step.completed');
    } finally {
      close();
    }
  });
});
