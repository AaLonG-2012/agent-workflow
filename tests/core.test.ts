import { describe, expect, it } from 'vitest';
import { validateWorkflow, workflowDigest } from '../packages/core/src/index.js';

function baseWorkflow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'wf_contract',
    name: '契约测试',
    version: 1,
    steps: [
      { id: 's0', title: '第一步' },
      { id: 's1', title: '第二步', dependsOn: ['s0'] },
    ],
    ...overrides,
  };
}

describe('workflow contract', () => {
  it('normalizes strings and applies canonical defaults', () => {
    const workflow = validateWorkflow({
      id: '  wf_contract  ',
      name: '  契约测试  ',
      version: 1,
      tags: ['  标签 ', '标签'],
      steps: [{ id: ' s0 ', title: ' 第一步 ' }],
    });

    expect(workflow.id).toBe('wf_contract');
    expect(workflow.name).toBe('契约测试');
    expect(workflow.tags).toEqual(['标签']);
    expect(workflow.format).toBe('awf.runbook/2');
    expect(workflow.steps[0]?.title).toBe('第一步');
  });

  it('keeps exact runbook step operations, bindings, batch and failure policy', () => {
    const workflow = validateWorkflow({
      id: 'wf_runbook',
      name: 'Runbook',
      version: 1,
      procedure: { phases: [{ id: 'collect', title: '采集' }] },
      steps: [{
        id: 's1',
        title: '枚举 X 关注列表',
        phase: 'collect',
        instructions: '打开 following 页面，滚动到没有新账号为止。',
        uses: [{ capability: 'browser.automation', kind: 'skill', preferred: 'ego-browser', operations: ['navigate', 'scroll'] }],
        execution: { mode: 'batch', batch: { itemsFrom: 'artifact:inventory.json', maxConcurrency: 2 } },
        expectedOutputs: [{ name: 'inventory', kind: 'json', path: 'x-following-inventory.json' }],
        failure: { onError: 'retry', rateLimit: { strategyRotation: ['slow', 'single-window'] } },
        gate: { type: 'coverage', criteria: ['accounts >= baseline'], onFail: 'loopback' },
      }],
    });

    const step = workflow.steps[0]!;
    expect(step.uses[0]?.preferred).toBe('ego-browser');
    expect(step.execution.mode).toBe('batch');
    expect(step.execution.batch?.maxConcurrency).toBe(2);
    expect(step.failure?.rateLimit?.strategyRotation).toContain('slow');
    expect(step.expectedOutputs[0]?.path).toBe('x-following-inventory.json');
    expect(workflow.procedure.phases[0]?.id).toBe('collect');
  });

  it('rejects duplicate step ids and missing dependencies', () => {
    expect(() => validateWorkflow(baseWorkflow({
      steps: [
        { id: 's0', title: 'A' },
        { id: 's0', title: 'B' },
      ],
    }))).toThrow(/步骤 ID 重复/);

    expect(() => validateWorkflow(baseWorkflow({
      steps: [{ id: 's0', title: 'A', dependsOn: ['missing'] }],
    }))).toThrow(/不存在的步骤/);
  });

  it('rejects dependency cycles', () => {
    expect(() => validateWorkflow(baseWorkflow({
      steps: [
        { id: 's0', title: 'A', dependsOn: ['s1'] },
        { id: 's1', title: 'B', dependsOn: ['s0'] },
      ],
    }))).toThrow(/循环/);
  });

  it('requires options for enum params', () => {
    expect(() => validateWorkflow(baseWorkflow({
      params: [{ name: 'mode', type: 'enum' }],
    }))).toThrow(/至少需要一个选项/);
  });

  it('produces a stable digest and ignores object key order', () => {
    const first = { id: 'wf_contract', name: '契约测试', version: 1, steps: [{ id: 's0', title: 'A', tools: ['read', 'glob'] }] };
    const second = { steps: [{ tools: ['read', 'glob'], title: 'A', id: 's0' }], version: 1, name: '契约测试', id: 'wf_contract' };
    expect(workflowDigest(first)).toBe(workflowDigest(second));
    expect(workflowDigest(first)).toMatch(/^wfsha256-[a-f0-9]{16}$/);
  });
});
