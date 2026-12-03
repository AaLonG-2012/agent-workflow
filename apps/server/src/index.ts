import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import sensible from '@fastify/sensible';
import fastifyStatic from '@fastify/static';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { AwfDatabase } from '@agent-workflow/storage';
import { AwfRuntime } from '@agent-workflow/runtime';
import { createMcpServer, createStatelessMcpTransport } from '@agent-workflow/mcp';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '../../..');
const dataDir = process.env.AWF_DATA_DIR ?? path.join(projectRoot, '.agent-workflow');
const workflowDir = process.env.AWF_WORKFLOWS_DIR ?? path.join(projectRoot, 'workflows');
const host = process.env.AWF_HOST ?? '127.0.0.1';
const port = Number(process.env.AWF_PORT ?? process.env.AWF_MCP_PORT ?? process.env.AWF_API_PORT ?? '7390');

const db = new AwfDatabase({ dataDir });
const runtime = new AwfRuntime({ db, workspaceRoot: path.join(dataDir, 'runs'), workflowDir });
const initialSync = runtime.syncWorkflowFiles();
if (initialSync.failed > 0) {
  console.warn(`Workflow sync: ${initialSync.imported} imported, ${initialSync.failed} failed`);
  for (const item of initialSync.errors) console.warn(`  ${item.file}: ${item.error}`);
}

function buildMcpServer(): ReturnType<typeof createMcpServer> {
  return createMcpServer(runtime);
}

function buildSse(reply: any): { send: (event: string, data: unknown) => void; close: () => void } {
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  let closed = false;
  return {
    send(event: string, data: unknown): void {
      if (!closed) reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    close(): void {
      closed = true;
    },
  };
}

const app = Fastify({ logger: false });
await app.register(sensible);

app.all('/mcp', async (request, reply) => {
  if (isInitializeRequest(request.body)) {
    const transport = await createStatelessMcpTransport();
    const server = buildMcpServer();
    await server.connect(transport);
    await transport.handleRequest(request.raw, reply.raw, request.body);
    await server.close();
    return reply;
  }

  const transport = await createStatelessMcpTransport();
  const server = buildMcpServer();
  await server.connect(transport);
  await transport.handleRequest(request.raw, reply.raw, request.body);
  await server.close();
  return reply;
});

function statusLabel(status: string): string {
  switch (status) {
    case 'completed':
    case 'done':
      return '已完成';
    case 'running':
      return '进行中';
    case 'paused':
      return '已暂停';
    case 'blocked':
      return '等待中';
    case 'failed':
      return '中断';
    case 'cancelled':
      return '已取消';
    case 'skipped':
      return '已跳过';
    case 'queued':
    case 'pending':
    default:
      return '未开始';
  }
}

function friendlyDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
}

function buildDashboard() {
  const runs = runtime.listRuns(100);
  const activeRuns = runs.filter((run) => ['running', 'queued', 'paused', 'blocked'].includes(run.status));
  const workflows = runtime.listWorkflows().flatMap((item) => {
    const workflow = runtime.getWorkflow(item.id);
    if (!workflow) return [];
    return [{
      key: workflow.id,
      name: workflow.name,
      icon: workflow.icon ?? '✦',
      summary: workflow.summary,
      description: workflow.description,
      category: workflow.category,
      tags: workflow.tags,
      skills: workflow.skills,
      version: workflow.version,
      stepCount: workflow.steps.length,
      params: workflow.params,
    }];
  });
  const live = activeRuns.map((run) => {
    const workflow = runtime.getWorkflow(run.workflowId) ?? runtime.getWorkflow(run.workflowId, run.version);
    const observed = new Map(run.steps.map((step) => [step.stepId, step]));
    const steps = (workflow?.steps ?? []).map((step) => {
      const state = observed.get(step.id);
      const status = state?.status ?? 'pending';
      return {
        key: step.id,
        title: step.title,
        subtitle: step.goal,
        status,
        statusLabel: statusLabel(status),
        unitsTotal: state?.unitsTotal ?? 0,
        unitsDone: state?.unitsDone ?? 0,
        unitsFailed: state?.unitsFailed ?? 0,
        unitsSkipped: state?.unitsSkipped ?? 0,
      };
    });
    const completedCount = steps.filter((step) => step.status === 'done' || step.status === 'skipped').length;
    const totalCount = steps.length || 1;
    const weighted = steps.reduce((acc, step) => {
      const weight = step.unitsTotal > 0 ? step.unitsTotal : 1;
      const completed = step.status === 'done' || step.status === 'skipped'
        ? weight
        : step.unitsTotal > 0
          ? step.unitsDone + step.unitsSkipped
          : 0;
      return { total: acc.total + weight, completed: acc.completed + completed };
    }, { total: 0, completed: 0 });
    const progress = weighted.total > 0 ? Math.round((weighted.completed / weighted.total) * 100) : 0;
    const currentStep = steps.find((step) => step.status === 'running') ?? steps.find((step) => step.status === 'pending');
    return {
      key: run.runId,
      workflowKey: run.workflowId,
      title: run.title || workflow?.name || run.workflowId,
      workflowName: workflow?.name ?? run.workflowId,
      status: run.status,
      statusLabel: statusLabel(run.status),
      progress,
      completedCount,
      totalCount: steps.length,
      currentStepTitle: currentStep?.title ?? '',
      startedAt: run.createdAt,
      updatedAt: run.updatedAt,
      steps,
    };
  });

  return { workflows, live };
}

app.get('/api/dashboard', async () => buildDashboard());

app.get('/health', async () => ({ ok: true, service: 'agent-workflow', version: '0.1.0' }));

app.get('/api/workflows', async () => runtime.listWorkflows());
app.get('/api/workflows/:id', async (request) => {
  const { id } = request.params as { id: string };
  const workflow = runtime.getWorkflow(id);
  if (!workflow) return app.httpErrors.notFound('Workflow not found');
  return workflow;
});

app.get('/api/runs', async () => runtime.listRuns());
app.get('/api/runs/:id', async (request) => {
  const { id } = request.params as { id: string };
  const run = runtime.getRun(id);
  if (!run) return app.httpErrors.notFound('Run not found');
  return run;
});

app.post('/api/runs', async (request) => {
  const body = request.body as {
    workflowId: string;
    version?: number;
    params?: Record<string, unknown>;
    actorId?: string;
    sessionId?: string;
    title?: string;
  };
  return runtime.startRun(body);
});

app.post('/api/runs/:id/finish', async (request) => {
  const { id } = request.params as { id: string };
  const body = request.body as { status: 'completed' | 'failed' | 'cancelled'; summary?: string; actorId?: string };
  return runtime.finishRun({ runId: id, ...body });
});

app.get('/api/runs/:id/events', async (request, reply) => {
  const { id } = request.params as { id: string };
  const query = request.query as { since?: string; limit?: string };
  const since = Number(query.since ?? '0');
  const limit = Math.min(Number(query.limit ?? '200'), 1000);
  if (!runtime.getRun(id)) return app.httpErrors.notFound('Run not found');

  const stream = buildSse(reply);
  let lastSeq = Number.isFinite(since) && since >= 0 ? since : 0;
  stream.send('connected', { runId: id, since: lastSeq });
  const flush = (): void => {
    for (const event of runtime.listEvents(id, lastSeq, limit)) {
      lastSeq = event.seq;
      stream.send('event', event);
    }
  };
  flush();
  const timer = setInterval(flush, 1000);
  const keepAlive = setInterval(() => stream.send('ping', { at: new Date().toISOString() }), 15000);
  request.raw.on('close', () => {
    stream.close();
    clearInterval(timer);
    clearInterval(keepAlive);
  });
  return reply;
});

app.get('/api/events', async (request, reply) => {
  const query = request.query as { since?: string; limit?: string };
  const since = Number(query.since ?? '0');
  const limit = Math.min(Number(query.limit ?? '200'), 1000);

  const stream = buildSse(reply);
  let lastSeq = Number.isFinite(since) && since >= 0 ? since : 0;
  stream.send('connected', { since: lastSeq });
  const flush = (): void => {
    const rows = db.db.prepare(
      'SELECT seq, run_id, event_type, payload_json, actor_id, created_at FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?',
    ).all(lastSeq, limit) as Array<{
      seq: number;
      run_id: string;
      event_type: string;
      payload_json: string;
      actor_id: string;
      created_at: string;
    }>;
    for (const row of rows) {
      lastSeq = row.seq;
      stream.send('event', {
        seq: row.seq,
        runId: row.run_id,
        type: row.event_type,
        payload: JSON.parse(row.payload_json),
        actorId: row.actor_id,
        createdAt: row.created_at,
      });
    }
  };
  flush();
  const timer = setInterval(flush, 1000);
  const keepAlive = setInterval(() => stream.send('ping', { at: new Date().toISOString() }), 15000);
  request.raw.on('close', () => {
    stream.close();
    clearInterval(timer);
    clearInterval(keepAlive);
  });
  return reply;
});

app.post('/api/workflows/reload', async () => runtime.syncWorkflowFiles());

const uiDist = path.join(projectRoot, 'apps/control-panel/dist');
if (existsSync(uiDist)) {
  await app.register(fastifyStatic, { root: uiDist, prefix: '/' });
  app.setNotFoundHandler((request, reply) => {
    const url = request.raw.url ?? '';
    if (url.startsWith('/api') || url.startsWith('/mcp')) {
      return reply.code(404).send({ error: 'Not found' });
    }
    return reply.sendFile('index.html');
  });
}

await app.listen({ host, port });

console.log(`Agent Workflow ready on http://${host}:${port}`);
console.log(`MCP endpoint: http://${host}:${port}/mcp`);
console.log(`Control panel API: http://${host}:${port}/api`);
console.log(`Workflow files: ${workflowDir}`);
console.log(`Data dir: ${dataDir}`);
