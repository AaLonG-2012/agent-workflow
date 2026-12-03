---
name: agent-workflow
description: Use Agent Workflow MCP tools to discover, start and execute reusable workflows. Workflow definitions and run state live in the Agent Workflow control plane, not in this skill or any single agent system.
disable-model-invocation: false
---

# Agent Workflow

This skill is a thin adapter. The authoritative workflow definitions and runtime state are exposed by the `agent-workflow` MCP server through `awf_*` tools.

## When to use

Use this skill when the user asks to run, continue, inspect or modify a reusable workflow, or when a task clearly matches an existing workflow in the registry.

## Rules

1. Do not invent workflow steps from memory. Call `awf_workflow_list` and `awf_workflow_get` first.
2. Start a run with `awf_run_start`. Keep the returned `runId`, `workspaceId`, `actorId` and `sessionId`.
3. Use `awf_step_next` to obtain the next step and its full instructions.
4. Before executing a step, call `awf_step_claim` and keep `leaseHandle` + `fencingToken`.
5. Execute the step using the user's available tools and skills. Write artifacts only inside the run workspace. Use `awf_workspace_path` to resolve safe paths.
6. Report progress with `awf_step_complete` or `awf_step_fail`. Include concise evidence and output references.
7. Finish with `awf_run_finish` using `completed`, `failed` or `cancelled`. Never silently abandon a run.
8. If multiple agents are involved, each must use a distinct `actorId`.
9. This skill does not own workflow state. Never duplicate full workflow instructions into this file.

## Minimal loop

```text
awf_workflow_list
awf_workflow_get
awf_run_start
loop:
  awf_step_next
  awf_step_claim
  perform step work
  awf_step_complete / awf_step_fail
awf_run_finish
```
