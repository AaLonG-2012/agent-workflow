import { createHash } from 'node:crypto';
import { z } from 'zod';

const text = z.string().trim();
const nonEmptyText = text.min(1);

const identifierSchema = z
  .string()
  .trim()
  .min(1)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u, '只能使用文字、数字、点、下划线和短横线');

const stringListSchema = z.array(nonEmptyText).default([]).transform((items) => [...new Set(items)]);

export const workflowParamTypeSchema = z.enum(['string', 'number', 'boolean', 'json', 'enum']);

export const workflowParamOptionSchema = z.object({
  label: nonEmptyText,
  value: z.union([z.string(), z.number(), z.boolean()]),
});

export const workflowParamSchema = z.object({
  name: identifierSchema,
  label: text.default(''),
  description: text.default(''),
  type: workflowParamTypeSchema.optional(),
  required: z.boolean().default(false),
  default: z.unknown().optional(),
  options: z.array(workflowParamOptionSchema).default([]),
  placeholder: text.optional(),
  secret: z.boolean().default(false),
});

export const workflowUseSchema = z.object({
  ref: identifierSchema.optional(),
  capability: nonEmptyText,
  kind: z.enum(['skill', 'tool', 'mcp', 'shell', 'http', 'human', 'builtin']).default('tool'),
  preferred: text.optional(),
  required: z.boolean().default(true),
  purpose: text.default(''),
  operations: stringListSchema,
});

export const workflowInputRefSchema = z.object({
  name: identifierSchema,
  from: text.default(''),
  required: z.boolean().default(false),
  description: text.default(''),
});

export const workflowScopeSchema = z.object({
  objectType: text.optional(),
  selector: text.optional(),
  itemKey: text.optional(),
  baseline: text.optional(),
  coverage: z.enum(['all', 'ratio', 'sample']).default('all'),
  minCount: z.number().int().nonnegative().optional(),
});

export const workflowBatchSchema = z.object({
  itemsFrom: text.optional(),
  batchSize: z.number().int().positive().default(10),
  maxConcurrency: z.number().int().positive().max(100).default(1),
  continueOnItemError: z.boolean().default(true),
  checkpointEvery: z.number().int().positive().default(10),
  completion: z.object({
    requiredRatio: z.number().min(0).max(1).default(1),
    allowDocumentedGaps: z.boolean().default(true),
  }).default({ requiredRatio: 1, allowDocumentedGaps: true }),
});

export const workflowExecutionSchema = z.object({
  mode: z.enum(['single', 'batch', 'loop', 'poll']).default('single'),
  batch: workflowBatchSchema.optional(),
  loop: z.object({
    while: text.optional(),
    maxIterations: z.number().int().positive().default(1),
    carry: stringListSchema,
  }).optional(),
  poll: z.object({
    until: text.optional(),
    intervalMs: z.number().int().positive().default(5000),
    timeoutMs: z.number().int().positive().default(600000),
  }).optional(),
}).default({ mode: 'single' });

export const workflowFailureSchema = z.object({
  onError: z.enum(['retry', 'fallback', 'continue', 'abort', 'escalate']).default('retry'),
  retry: z.object({
    maxAttempts: z.number().int().min(1).max(100).default(2),
    backoffMs: z.number().int().min(0).max(3_600_000).default(1000),
    retryOn: stringListSchema,
  }).default({ maxAttempts: 2, backoffMs: 1000, retryOn: [] }),
  rateLimit: z.object({
    detect: text.optional(),
    backoff: z.enum(['fixed', 'exponential']).default('exponential'),
    baseMs: z.number().int().positive().default(60000),
    maxMs: z.number().int().positive().default(900000),
    maxWaitMs: z.number().int().positive().default(3600000),
    strategyRotation: stringListSchema,
    resumeFrom: z.enum(['work_item', 'step']).default('work_item'),
    neverReduceCoverage: z.boolean().default(true),
  }).optional(),
  fallback: z.array(z.object({
    when: text.default(''),
    stepId: identifierSchema.optional(),
    strategy: text.optional(),
  })).default([]),
  onItemFailure: z.enum(['continue', 'stop']).default('continue'),
  escalation: z.object({
    requireApproval: z.boolean().default(false),
    gapSeverity: z.enum(['minor', 'major', 'blocking']).default('major'),
  }).optional(),
});

export const workflowGateSchema = z.object({
  type: z.enum(['quality', 'approval', 'coverage', 'custom']).default('quality'),
  criteria: stringListSchema,
  onFail: z.enum(['loopback', 'block', 'skip', 'ask']).default('block'),
  target: identifierSchema.optional(),
});

export const workflowExpectedOutputSchema = z.object({
  name: identifierSchema,
  kind: text.default('file'),
  path: text.default(''),
  required: z.boolean().default(true),
  minCount: z.number().int().positive().optional(),
});

export const workflowEvidenceSchema = z.object({
  kind: text.default('note'),
  description: text.default(''),
  per: z.enum(['step', 'item', 'run']).default('step'),
  minimum: z.number().int().positive().default(1),
  mustResolve: z.boolean().default(false),
});

export const workflowStepSchema = z.object({
  id: identifierSchema,
  title: nonEmptyText,
  goal: text.default(''),
  phase: identifierSchema.optional(),
  order: z.number().int().nonnegative().optional(),
  kind: z.enum(['operation', 'collection', 'transform', 'gate', 'output', 'handoff', 'review']).default('operation'),
  instructions: text.default(''),
  skills: stringListSchema,
  tools: stringListSchema,
  uses: z.array(workflowUseSchema).default([]),
  inputs: z.array(workflowInputRefSchema).default([]),
  scope: workflowScopeSchema.optional(),
  execution: workflowExecutionSchema,
  when: z.object({
    description: text.default(''),
    expr: text.default(''),
  }).optional(),
  expectedOutput: text.default(''),
  expectedOutputs: z.array(workflowExpectedOutputSchema).default([]),
  evidence: z.array(workflowEvidenceSchema).default([]),
  success: stringListSchema,
  failure: workflowFailureSchema.optional(),
  gate: workflowGateSchema.optional(),
  optionality: z.enum(['required', 'optional', 'conditional']).default('required'),
  optional: z.boolean().default(false),
  checkpoint: z.boolean().default(false),
  estMinutes: z.number().int().nonnegative().optional(),
  estimate: z.object({
    min: z.number().nonnegative().optional(),
    typical: z.number().nonnegative().optional(),
    max: z.number().nonnegative().optional(),
  }).optional(),
  dependsOn: z.array(identifierSchema).default([]).transform((items) => [...new Set(items)]),
  evidenceRequirements: stringListSchema,
  retry: z.object({
    maxAttempts: z.number().int().min(1).max(100).default(2),
    backoffMs: z.number().int().min(0).max(300_000).default(1000),
  }).default({ maxAttempts: 2, backoffMs: 1000 }),
  guards: z.object({
    requireConfirm: z.boolean().default(false),
    destructive: z.boolean().default(false),
  }).default({ requireConfirm: false, destructive: false }),
}).transform((step) => {
  const derivedUses = step.uses.length > 0 ? step.uses : deriveLegacyUses(step.skills, step.tools);
  return {
    ...step,
    uses: derivedUses,
    optionality: step.optional && step.optionality === 'required' ? 'optional' as const : step.optionality,
    gate: step.gate ?? (step.checkpoint ? { type: 'approval' as const, criteria: [], onFail: 'block' as const } : undefined),
    estimate: step.estimate ?? (step.estMinutes ? { typical: step.estMinutes } : undefined),
  };
});

function deriveLegacyUses(skills: string[], tools: string[]): WorkflowUse[] {
  const uses: WorkflowUse[] = [];
  const seen = new Set<string>();
  for (const skill of skills) {
    if (!skill || seen.has(skill)) continue;
    seen.add(skill);
    uses.push({ capability: `skill.${skill}`, kind: 'skill', preferred: skill, required: true, purpose: '', operations: [] });
  }
  for (const tool of tools) {
    if (!tool || seen.has(tool)) continue;
    seen.add(tool);
    uses.push({
      capability: `tool.${tool}`,
      kind: tool.startsWith('mcp__') ? 'mcp' : 'tool',
      preferred: tool,
      required: true,
      purpose: '',
      operations: [],
    });
  }
  return uses;
}

export const workflowPhaseSchema = z.object({
  id: identifierSchema,
  title: nonEmptyText,
  order: z.number().int().nonnegative().default(0),
  description: text.default(''),
});

export const workflowCompletionSchema = z.object({
  requiredSteps: z.array(identifierSchema).default([]),
  requiredGates: z.array(identifierSchema).default([]),
  allowCompletedWithGaps: z.boolean().default(true),
}).default({ requiredSteps: [], requiredGates: [], allowCompletedWithGaps: true });

export const workflowProcedureSchema = z.object({
  objective: text.default(''),
  phases: z.array(workflowPhaseSchema).default([]),
  completion: workflowCompletionSchema,
}).default({ objective: '', phases: [], completion: { requiredSteps: [], requiredGates: [], allowCompletedWithGaps: true } });

export const workflowGuardSchema = z.object({
  requireConfirm: z.boolean().default(false),
  destructive: z.boolean().default(false),
  stopOnFailure: z.boolean().default(true),
}).default({ requireConfirm: false, destructive: false, stopOnFailure: true });

export const workflowRevisionSchema = z.object({
  version: z.number().int().positive(),
  at: z.string().default(''),
  by: z.string().default('system'),
  note: z.string().default(''),
});

export const workflowStatsSchema = z.object({
  runs: z.number().int().nonnegative().default(0),
  success: z.number().int().nonnegative().default(0),
  lastRunAt: z.string().optional(),
});

export const WORKFLOW_FORMAT = 'awf.runbook/2' as const;

const workflowBaseSchema = z.object({
  format: z.union([z.literal('agent-workflow/v1'), z.literal(WORKFLOW_FORMAT)]).default(WORKFLOW_FORMAT),
  // DSH compatibility marker. New definitions do not need it.
  schema: z.literal(2).optional(),
  id: identifierSchema,
  name: nonEmptyText,
  version: z.number().int().positive(),
  summary: text.default(''),
  description: text.default(''),
  category: text.default(''),
  tags: stringListSchema,
  icon: text.optional(),
  favorite: z.boolean().default(false),
  whenToUse: stringListSchema,
  skills: stringListSchema,
  params: z.array(workflowParamSchema).default([]),
  procedure: workflowProcedureSchema,
  steps: z.array(workflowStepSchema).min(1),
  outputs: stringListSchema,
  guards: workflowGuardSchema,
  stats: workflowStatsSchema.default({ runs: 0, success: 0 }),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  revisionLog: z.array(workflowRevisionSchema).default([]),
  awf: z.object({
    format: z.number().int().positive().default(1),
    concurrency: z.object({
      maxRuns: z.number().int().positive().default(3),
    }).default({ maxRuns: 3 }),
    artifactRoot: text.default('runs/{runId}/workspace'),
  }).default({
    format: 1,
    concurrency: { maxRuns: 3 },
    artifactRoot: 'runs/{runId}/workspace',
  }),
});

export const workflowSchema = workflowBaseSchema.superRefine((workflow, ctx) => {
  const stepIds = new Set<string>();
  for (const [index, step] of workflow.steps.entries()) {
    if (stepIds.has(step.id)) {
      ctx.addIssue({ code: 'custom', message: `步骤 ID 重复：${step.id}`, path: ['steps', index, 'id'] });
    }
    stepIds.add(step.id);
  }

  const phaseIds = new Set(workflow.procedure.phases.map((phase) => phase.id));
  for (const [index, step] of workflow.steps.entries()) {
    if (step.phase && phaseIds.size > 0 && !phaseIds.has(step.phase)) {
      ctx.addIssue({ code: 'custom', message: `步骤 ${step.id} 引用了不存在的阶段 ${step.phase}`, path: ['steps', index, 'phase'] });
    }
  }

  const paramNames = new Set<string>();
  for (const [index, param] of workflow.params.entries()) {
    if (paramNames.has(param.name)) {
      ctx.addIssue({ code: 'custom', message: `参数名重复：${param.name}`, path: ['params', index, 'name'] });
    }
    paramNames.add(param.name);
    if (param.type === 'enum' && param.options.length === 0) {
      ctx.addIssue({ code: 'custom', message: `枚举参数 ${param.name} 至少需要一个选项`, path: ['params', index, 'options'] });
    }
  }

  const graph = new Map(workflow.steps.map((step) => [step.id, step.dependsOn]));
  for (const [index, step] of workflow.steps.entries()) {
    for (const dependency of step.dependsOn) {
      if (!graph.has(dependency)) {
        ctx.addIssue({ code: 'custom', message: `步骤 ${step.id} 依赖了不存在的步骤 ${dependency}`, path: ['steps', index, 'dependsOn'] });
      }
      if (dependency === step.id) {
        ctx.addIssue({ code: 'custom', message: `步骤 ${step.id} 不能依赖自己`, path: ['steps', index, 'dependsOn'] });
      }
    }
  }

  for (const stepId of workflow.procedure.completion.requiredSteps) {
    if (!stepIds.has(stepId)) {
      ctx.addIssue({ code: 'custom', message: `完成条件引用了不存在的步骤 ${stepId}`, path: ['procedure', 'completion', 'requiredSteps'] });
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const hasCycle = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    for (const dependency of graph.get(id) ?? []) {
      if (hasCycle(dependency)) return true;
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  if ([...graph.keys()].some((id) => hasCycle(id))) {
    ctx.addIssue({ code: 'custom', message: '步骤依赖存在循环', path: ['steps'] });
  }
});

export type WorkflowDefinition = z.infer<typeof workflowSchema>;
export type Workflow = WorkflowDefinition;
export type WorkflowStep = z.infer<typeof workflowStepSchema>;
export type WorkflowParam = z.infer<typeof workflowParamSchema>;
export type WorkflowParamType = z.infer<typeof workflowParamTypeSchema>;
export type WorkflowUse = z.infer<typeof workflowUseSchema>;
export type WorkflowFailure = z.infer<typeof workflowFailureSchema>;
export type WorkflowGate = z.infer<typeof workflowGateSchema>;
export type WorkflowExpectedOutput = z.infer<typeof workflowExpectedOutputSchema>;
export type WorkflowEvidence = z.infer<typeof workflowEvidenceSchema>;

export const RUN_STATUSES = ['queued', 'running', 'paused', 'blocked', 'completed', 'failed', 'cancelled'] as const;
export const STEP_STATUSES = ['pending', 'running', 'blocked', 'done', 'skipped', 'failed'] as const;

export const runStatusSchema = z.enum(RUN_STATUSES);
export const stepStatusSchema = z.enum(STEP_STATUSES);

export function validateWorkflow(input: unknown): WorkflowDefinition {
  return workflowSchema.parse(input);
}

function sortForCanonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortForCanonicalJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortForCanonicalJson((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

export function canonicalWorkflowJson(input: unknown): string {
  return JSON.stringify(sortForCanonicalJson(workflowSchema.parse(input)));
}

export function workflowDigest(input: unknown): string {
  return `wfsha256-${createHash('sha256').update(canonicalWorkflowJson(input)).digest('hex').slice(0, 16)}`;
}

export function nextPendingStep(
  workflow: WorkflowDefinition,
  stepRuns: Array<{ stepId: string; status: string }>,
): WorkflowStep | null {
  const done = new Set(stepRuns.filter((s) => s.status === 'done' || s.status === 'skipped').map((s) => s.stepId));
  for (const step of workflow.steps) {
    if (done.has(step.id)) continue;
    if (step.dependsOn.every((dependency) => done.has(dependency))) return step;
  }
  return null;
}
