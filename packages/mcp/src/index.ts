import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { AwfRuntime } from '@agent-workflow/runtime';

function textResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

function errorResult(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { isError: true as const, content: [{ type: 'text' as const, text: message }] };
}

function actorSchema() {
  return z.string().min(1).optional();
}

export function createMcpServer(runtime: AwfRuntime): McpServer {
  const server = new McpServer({ name: 'agent-workflow', version: '0.1.0' }, {
    capabilities: {
      tools: { listChanged: true },
    },
  });

  server.registerTool(
    'awf_workflow_list',
    {
      description: 'List available workflows in the Agent Workflow registry.',
      inputSchema: z.object({}),
    },
    async () => {
      try {
        return textResult({ workflows: runtime.listWorkflows() });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_workflow_get',
    {
      description: 'Get a full workflow definition. Pass version for a pinned version, otherwise latest.',
      inputSchema: z.object({
        workflowId: z.string().min(1),
        version: z.number().int().positive().optional(),
      }),
    },
    async ({ workflowId, version }) => {
      try {
        const workflow = runtime.getWorkflow(workflowId, version);
        if (!workflow) throw new Error(`Workflow not found: ${workflowId}${version ? `@${version}` : ''}`);
        return textResult(workflow);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_workflow_validate',
    {
      description: 'Validate a workflow definition without saving it.',
      inputSchema: z.object({ definition: z.record(z.string(), z.unknown()) }),
    },
    async ({ definition }) => {
      try {
        const workflow = runtime.validateWorkflow(definition);
        return textResult({ valid: true, id: workflow.id, version: workflow.version, stepCount: workflow.steps.length });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_workflow_reload',
    {
      description: 'Reload workflow definitions from the local workflows directory (file-first registry).',
      inputSchema: z.object({}),
    },
    async () => {
      try {
        return textResult(runtime.syncWorkflowFiles());
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_run_start',
    {
      description: 'Start a new pinned workflow run. title is the human-readable task name used to distinguish concurrent runs.',
      inputSchema: z.object({
        workflowId: z.string().min(1),
        version: z.number().int().positive().optional(),
        title: z.string().min(1),
        params: z.record(z.string(), z.unknown()).default({}),
        actorId: actorSchema(),
        sessionId: z.string().min(1).optional(),
      }),
    },
    async ({ workflowId, version, params, actorId, sessionId, title }) => {
      try {
        return textResult(runtime.startRun({ workflowId, version, params, actorId, sessionId, title }));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_run_get',
    {
      description: 'Get run status, steps, evidence, params and revision.',
      inputSchema: z.object({ runId: z.string().min(1) }),
    },
    async ({ runId }) => {
      try {
        const run = runtime.getRun(runId);
        if (!run) throw new Error(`Run not found: ${runId}`);
        return textResult(run);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_run_events',
    {
      description: 'Read appended events for a run. Use sinceSeq for incremental polling.',
      inputSchema: z.object({
        runId: z.string().min(1),
        sinceSeq: z.number().int().nonnegative().default(0),
        limit: z.number().int().positive().max(1000).default(200),
      }),
    },
    async ({ runId, sinceSeq, limit }) => {
      try {
        return textResult({ events: runtime.listEvents(runId, sinceSeq, limit) });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_step_next',
    {
      description: 'Return the next executable step for a run, including full instructions.',
      inputSchema: z.object({ runId: z.string().min(1) }),
    },
    async ({ runId }) => {
      try {
        return textResult(runtime.nextStep(runId));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_step_claim',
    {
      description: 'Claim a step and receive a leaseHandle plus fencingToken.',
      inputSchema: z.object({
        runId: z.string().min(1),
        stepId: z.string().min(1),
        actorId: actorSchema(),
        leaseDurationMs: z.number().int().min(10000).max(3600000).default(300000),
      }),
    },
    async ({ runId, stepId, actorId, leaseDurationMs }) => {
      try {
        return textResult(runtime.claimStep({ runId, stepId, actorId, leaseDurationMs }));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_step_complete',
    {
      description: 'Complete a claimed step. Requires leaseHandle and fencingToken from awf_step_claim.',
      inputSchema: z.object({
        runId: z.string().min(1),
        stepId: z.string().min(1),
        leaseHandle: z.string().min(1),
        fencingToken: z.number().int().positive(),
        actorId: actorSchema(),
        evidence: z.array(z.unknown()).default([]),
        outputs: z.record(z.string(), z.unknown()).default({}),
        note: z.string().optional(),
      }),
    },
    async (input) => {
      try {
        return textResult(runtime.completeStep(input));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_step_fail',
    {
      description: 'Mark a claimed step as failed. Requires a valid lease.',
      inputSchema: z.object({
        runId: z.string().min(1),
        stepId: z.string().min(1),
        leaseHandle: z.string().min(1),
        fencingToken: z.number().int().positive(),
        actorId: actorSchema(),
        error: z.string().min(1),
      }),
    },
    async (input) => {
      try {
        return textResult(runtime.failStep(input));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_step_skip',
    {
      description: 'Skip an optional step with a reason.',
      inputSchema: z.object({
        runId: z.string().min(1),
        stepId: z.string().min(1),
        actorId: actorSchema(),
        reason: z.string().min(1),
      }),
    },
    async (input) => {
      try {
        return textResult(runtime.skipStep(input));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_work_item_update',
    {
      description: 'Update one batch item inside a step (e.g. one X account or one topic).',
      inputSchema: z.object({
        runId: z.string().min(1),
        stepId: z.string().min(1),
        itemKey: z.string().min(1),
        status: z.string().min(1),
        actorId: actorSchema(),
        error: z.string().nullable().optional(),
        output: z.unknown().optional(),
      }),
    },
    async (input) => {
      try {
        return textResult(runtime.updateWorkItem(input));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_work_item_list',
    {
      description: 'List batch items and their status for a step.',
      inputSchema: z.object({
        runId: z.string().min(1),
        stepId: z.string().min(1),
      }),
    },
    async ({ runId, stepId }) => {
      try {
        return textResult({ items: runtime.listWorkItems(runId, stepId) });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_step_attempts',
    {
      description: 'List every attempt for a step, preserving retries and rate-limit recovery history.',
      inputSchema: z.object({
        runId: z.string().min(1),
        stepId: z.string().min(1).optional(),
      }),
    },
    async ({ runId, stepId }) => {
      try {
        return textResult({ attempts: runtime.listStepAttempts(runId, stepId) });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_run_finish',
    {
      description: 'Finish a run with completed, failed or cancelled status.',
      inputSchema: z.object({
        runId: z.string().min(1),
        actorId: actorSchema(),
        status: z.enum(['completed', 'failed', 'cancelled']),
        summary: z.string().optional(),
      }),
    },
    async (input) => {
      try {
        return textResult(runtime.finishRun(input));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'awf_workspace_path',
    {
      description: 'Resolve a safe absolute path inside a run workspace. Rejects path escapes.',
      inputSchema: z.object({
        runId: z.string().min(1),
        relativePath: z.string().min(1),
      }),
    },
    async ({ runId, relativePath }) => {
      try {
        return textResult({ path: runtime.resolveRunPath(runId, relativePath) });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}

export async function createStatelessMcpTransport(): Promise<StreamableHTTPServerTransport> {
  return new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
}

export function newHandle(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll('-', '')}`;
}
