import {
  ActivityFailure,
  CancellationScope,
  ChildWorkflowFailure,
  condition,
  executeChild,
  getExternalWorkflowHandle,
  isCancellation,
  log,
  patched,
  proxyActivities,
  setHandler,
  sleep,
  uuid4,
  workflowInfo,
} from '@temporalio/workflow';
import { usesAiOutput } from '@saas/shared/automations/ai-output';
import type { AiAgentNodeConfig, AutomationEdge, AutomationNode } from '@saas/shared';
import {
  agentApprovalRequestedSignal,
  agentReActWorkflow,
  approvalSignal,
} from '../../channels/workflows/agent-react.workflow';
import type * as activities from './automation.activities';
import type { createAutomationActions } from './automation-actions';
import type { createShopActions } from './shop-actions';
import type { createRunRecordActivities } from './run-record.activities';
import { durationToMs } from './duration';
import type {
  ChannelMessageActivityConfig,
  RecordLookupActivityConfig,
  StaffNotificationActivityConfig,
} from './interfaces';

/**
 * The Kerf record step's read-only actions (`AUTOMATION_RECORD_ACTIONS` in
 * `@saas/shared`). Spelled out here because the workflow sandbox bundles only
 * import-free shared files.
 */
function isRecordLookup(config: Record<string, unknown>): boolean {
  return config.action === 'get' || config.entity === 'summary';
}
import {
  evaluateExpression,
  ExpressionContext,
  interpolateObject,
} from './expression-evaluator';
import {
  AiPromptActivityConfig,
  approveNodeSignal,
  AutomationActionContext,
  CrmMutationActivityConfig,
  DynamicWorkflowInput,
  EmailActivityConfig,
  getExecutionStateQuery,
  HttpActivityConfig,
  NodeApprovalSignalPayload,
  NodeRejectionSignalPayload,
  PendingApprovalState,
  rejectNodeSignal,
  WorkflowExecutionState,
} from './interfaces';

const {
  executeHttpActivity,
  executeAiPromptActivity,
  executeEmailActivity,
  executeCodeTransformActivity,
  executeCrmMutationActivity,
  executeChannelMessageActivity,
  executeStaffNotificationActivity,
  executeRecordLookupActivity,
  recordNodeResultActivity,
  recordRunFinishedActivity,
} = proxyActivities<
  typeof activities &
    ReturnType<typeof createAutomationActions> &
    ReturnType<typeof createShopActions> &
    ReturnType<typeof createRunRecordActivities>
>({
  startToCloseTimeout: '5 minutes',
  retry: {
    maximumAttempts: 3,
  },
});

/**
 * Temporal wraps a failed activity or child workflow ("Activity task failed",
 * "Child Workflow execution failed"); the step's own reason is the innermost cause.
 */
function failureReason(err: any): string {
  if (err instanceof ActivityFailure || err instanceof ChildWorkflowFailure) {
    let reason: Error = err;
    while (reason.cause instanceof Error && reason.cause.message) {
      reason = reason.cause;
    }
    return reason.message;
  }
  return err?.message || String(err);
}

/** When a wait that started at `requestedAtMs` times out; null if the timeout can't be read. */
function approvalExpiresAt(
  requestedAtMs: number,
  timeoutDuration: string | undefined,
): string | null {
  const ms = durationToMs(timeoutDuration);
  return ms === null ? null : new Date(requestedAtMs + ms).toISOString();
}

/**
 * The agent's approval wait in a form its workflow accepts ("30 minutes",
 * not "30m"). A short form is spelled out; anything unreadable waits 3 days.
 */
function agentApprovalTimeout(timeoutDuration: string | undefined): string {
  const value = (timeoutDuration ?? '').trim();
  if (/^\d+(?:\.\d+)?\s*(milliseconds?|seconds?|minutes?|hours?|days?)$/i.test(value)) {
    return value;
  }
  const ms = durationToMs(value);
  return ms !== null && ms > 0 ? `${ms} milliseconds` : '3 days';
}

export async function dynamicDagWorkflow(
  input: DynamicWorkflowInput,
): Promise<WorkflowExecutionState> {
  const startedAt = new Date().toISOString();

  // Only a real event says what the run is about: a test run's record is
  // invented, and a webhook's payload is whatever the caller sent.
  const { eventType, entityId } = input.triggerPayload ?? {};
  const startedBy =
    input.triggerType === 'CRM_EVENT' &&
    !input.testRun &&
    typeof eventType === 'string' &&
    typeof entityId === 'string'
      ? { eventType, entityId }
      : undefined;

  // In-memory maps for signal coordination
  const approvedNodes = new Map<string, NodeApprovalSignalPayload>();
  const rejectedNodes = new Map<string, NodeRejectionSignalPayload>();
  let activeAgentNodeId: string | undefined;
  let activeAgentWorkflowId: string | undefined;

  const executionState: WorkflowExecutionState = {
    executionId: input.executionId,
    workflowId: input.workflowId,
    tenantId: input.tenantId,
    status: 'RUNNING',
    currentNodeId: null,
    nodeResults: {},
    pendingApprovals: {},
    startedAt,
    finishedAt: null,
    errorMessage: null,
  };

  // Signal handlers
  setHandler(
    approveNodeSignal,
    (payload: NodeApprovalSignalPayload | string) => {
      const data: NodeApprovalSignalPayload =
        typeof payload === 'string' ? { nodeId: payload } : payload;
      if (!executionState.pendingApprovals[data.nodeId]) return;
      approvedNodes.set(data.nodeId, data);
      if (
        data.nodeId === activeAgentNodeId &&
        activeAgentWorkflowId
      ) {
        return getExternalWorkflowHandle(activeAgentWorkflowId).signal(
          approvalSignal,
          { approved: true, note: data.comment },
        );
      }
    },
  );

  setHandler(
    rejectNodeSignal,
    (payload: NodeRejectionSignalPayload | string) => {
      const data: NodeRejectionSignalPayload =
        typeof payload === 'string' ? { nodeId: payload } : payload;
      if (!executionState.pendingApprovals[data.nodeId]) return;
      rejectedNodes.set(data.nodeId, data);
      if (
        data.nodeId === activeAgentNodeId &&
        activeAgentWorkflowId
      ) {
        return getExternalWorkflowHandle(activeAgentWorkflowId).signal(
          approvalSignal,
          { approved: false, note: data.reason },
        );
      }
    },
  );

  setHandler(agentApprovalRequestedSignal, async (request) => {
    const node = input.nodes.find((candidate) => candidate.id === request.nodeId);
    const requestedAtMs = Date.now();
    const requestedAt = new Date(requestedAtMs).toISOString();
    executionState.pendingApprovals[request.nodeId] = {
      nodeId: request.nodeId,
      nodeLabel: node?.data?.label ?? 'AI Agent Node',
      requestedAt,
      timeoutDuration:
        node?.data?.timeoutDuration ?? node?.data?.config?.timeoutDuration,
      context: { tool: request.tool, preview: request.preview },
    };
    executionState.status = 'WAITING_APPROVAL';
    const pendingAction = {
      tool: request.tool,
      preview: request.preview,
    };
    executionState.nodeResults[request.nodeId] = {
      status: 'WAITING',
      input: node?.data?.config,
      startedAt: new Date().toISOString(),
      output: { pendingAction },
    };
    await recordNodeResultActivity({
      executionId: input.executionId,
      workflowId: input.workflowId,
      tenantId: input.tenantId,
      nodeId: request.nodeId,
      nodeType: node?.type,
      label: node?.data?.label,
      status: 'WAITING',
      input: node?.data?.config,
      output: { pendingAction },
      startedAt: executionState.nodeResults[request.nodeId].startedAt,
      approval: {
        id: uuid4(),
        kind: 'agent_action',
        title: node?.data?.label || 'AI Agent',
        details: { tool: request.tool, preview: request.preview },
        requestedAt,
        // The agent step waits as long as its own timeout, 3 days by default.
        expiresAt: approvalExpiresAt(
          requestedAtMs,
          node?.data?.timeoutDuration ||
            node?.data?.config?.timeoutDuration ||
            '3 days',
        ),
      },
    });
  });

  // Query handler
  setHandler(getExecutionStateQuery, () => executionState);

  async function runDag(): Promise<WorkflowExecutionState> {
    const nodesById = new Map<string, AutomationNode>(
      input.nodes.map((n) => [n.id, n]),
    );
    const outgoingEdges = new Map<string, AutomationEdge[]>();

    for (const edge of input.edges) {
      const list = outgoingEdges.get(edge.source) || [];
      list.push(edge);
      outgoingEdges.set(edge.source, list);
    }

    // Determine starting trigger node
    let startNodeId = input.triggerNodeId;
    if (!startNodeId) {
      const triggerNode = input.nodes.find((n) =>
        [
          'webhookTrigger',
          'scheduleTrigger',
          'crmEventTrigger',
          'manualTrigger',
        ].includes(n.type),
      );
      if (triggerNode) {
        startNodeId = triggerNode.id;
      } else {
        // Find node with no incoming edges
        const targetIds = new Set(input.edges.map((e) => e.target));
        const rootNode = input.nodes.find((n) => !targetIds.has(n.id));
        startNodeId = rootNode ? rootNode.id : input.nodes[0]?.id;
      }
    }

    if (!startNodeId || !nodesById.has(startNodeId)) {
      executionState.status = 'COMPLETED';
      executionState.finishedAt = new Date().toISOString();
      return executionState;
    }

    // Queue holds { nodeId, previousOutput }
    const queue: Array<{ nodeId: string; previousOutput: any }> = [
      { nodeId: startNodeId, previousOutput: input.triggerPayload },
    ];

    const processedNodeIds = new Set<string>();

    while (queue.length > 0) {
      const { nodeId, previousOutput } = queue.shift()!;
      const node = nodesById.get(nodeId);

      if (!node) continue;

      executionState.currentNodeId = nodeId;
      const nodeStartTime = Date.now();
      const nodeStartedAtIso = new Date(nodeStartTime).toISOString();

      // Build execution context for expression interpolation
      const nodeContextMap: Record<
        string,
        { json?: any; data?: any; output?: any; [key: string]: any }
      > = {};

      for (const [id, res] of Object.entries(executionState.nodeResults)) {
        const nodeMeta = nodesById.get(id);
        const outputData = res.output ?? {};
        const jsonPayload =
          outputData &&
          typeof outputData === 'object' &&
          'data' in outputData &&
          outputData.data &&
          typeof outputData.data === 'object'
            ? { ...outputData.data, ...outputData }
            : outputData;

        const nodeEntry = {
          json: jsonPayload,
          data: outputData,
          output: outputData,
          response: outputData,
          result: outputData,
        };

        nodeContextMap[id] = nodeEntry;
        if (nodeMeta?.data?.label) {
          nodeContextMap[nodeMeta.data.label] = nodeEntry;
        }
      }

      const prevJson =
        previousOutput &&
        typeof previousOutput === 'object' &&
        'data' in previousOutput &&
        previousOutput.data &&
        typeof previousOutput.data === 'object'
          ? { ...previousOutput.data, ...previousOutput }
          : (previousOutput ?? {});

      const context: ExpressionContext = {
        $json: prevJson,
        $trigger: input.triggerPayload ?? {},
        $node: nodeContextMap,
      };

      let nodeOutput: any = null;
      let branchHandle: string | null = null;
      let nodeError: string | undefined;

      try {
        // Interpolate node configuration
        const rawConfig = node.data?.config || {};
        const config = interpolateObject(rawConfig, context);
        const actionContext: AutomationActionContext = {
          tenantId: input.tenantId,
          workflowId: input.workflowId,
          workflowName: input.workflowName ?? '',
          executionId: input.executionId,
          nodeId: node.id,
          ownerUserId: input.ownerUserId,
          aiWritten: usesAiOutput(node, input.nodes, input.edges),
          ...(input.testRun ? { testRun: true } : {}),
          ...(startedBy ? { startedBy } : {}),
        };

        switch (node.type) {
          case 'webhookTrigger':
          case 'scheduleTrigger':
          case 'crmEventTrigger':
          case 'manualTrigger':
            nodeOutput = input.triggerPayload;
            break;

          case 'httpRequestNode':
            nodeOutput = await executeHttpActivity(
              config as unknown as HttpActivityConfig,
            );
            break;

          case 'aiPromptNode':
            nodeOutput = await executeAiPromptActivity(
              config as unknown as AiPromptActivityConfig,
              actionContext,
            );
            break;

          case 'sendEmailNode':
            nodeOutput = await executeEmailActivity(
              config as unknown as EmailActivityConfig,
              actionContext,
            );
            break;

          case 'transformNode':
            nodeOutput = await executeCodeTransformActivity({
              code: config.code || '',
              input: context.$json,
              context: config.context || context,
            });
            break;

          case 'sendMessageNode':
            nodeOutput = await executeChannelMessageActivity(
              config as unknown as ChannelMessageActivityConfig,
              actionContext,
            );
            break;

          case 'notifyStaffNode':
            nodeOutput = await executeStaffNotificationActivity(
              config as unknown as StaffNotificationActivityConfig,
              actionContext,
            );
            break;

          case 'crmMutateNode':
            // Lookups read; everything else changes a record.
            nodeOutput = isRecordLookup(config)
              ? await executeRecordLookupActivity(
                  config as unknown as RecordLookupActivityConfig,
                  actionContext,
                )
              : await executeCrmMutationActivity(
                  config as unknown as CrmMutationActivityConfig,
                  actionContext,
                );
            break;

          case 'delayNode': {
            // An emptied field in the editor is unset, not a zero-length wait.
            const raw =
              [config.durationMs, config.duration, config.delay].find(
                (v) => v != null && !(typeof v === 'string' && v.trim() === ''),
              ) ??
              // Wait steps saved by older builds of the editor carry only
              // `delayMinutes`: honour it rather than waiting one second.
              (Number(config.delayMinutes) > 0
                ? Number(config.delayMinutes) * 60_000
                : '1s');
            // A bare number (or numeric string) is milliseconds; "5s" style strings pass through.
            const duration =
              typeof raw === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(raw)
                ? Number(raw)
                : raw;
            // A test run shows what would happen now, not in three days.
            if (input.testRun) {
              nodeOutput = { delayed: false, skippedInTestRun: true, duration };
              break;
            }
            await sleep(duration);
            nodeOutput = { delayed: true, duration };
            break;
          }

          case 'conditionNode': {
            let conditionValue = false;
            if (config.expression !== undefined) {
              conditionValue = Boolean(
                evaluateExpression(config.expression, context),
              );
            } else if (config.condition !== undefined) {
              conditionValue = Boolean(
                typeof config.condition === 'string'
                  ? evaluateExpression(config.condition, context)
                  : config.condition,
              );
            } else if (config.rules && Array.isArray(config.rules)) {
              conditionValue = config.rules.every((rule: any) =>
                Boolean(
                  evaluateExpression(rule.expression || rule.condition, context),
                ),
              );
            }

            nodeOutput = { result: conditionValue };
            branchHandle = conditionValue ? 'true' : 'false';
            break;
          }

          case 'approvalNode': {
            const timeoutDuration =
              node.data.timeoutDuration || config.timeoutDuration || '3 days';

            const requestedAtMs = Date.now();
            const pendingApproval: PendingApprovalState = {
              nodeId: node.id,
              nodeLabel: node.data.label || 'Approval Node',
              requestedAt: new Date(requestedAtMs).toISOString(),
              timeoutDuration,
              context: config,
            };

            executionState.status = 'WAITING_APPROVAL';
            executionState.pendingApprovals[node.id] = pendingApproval;
            executionState.nodeResults[node.id] = {
              status: 'WAITING',
              input: config,
              startedAt: nodeStartedAtIso,
            };

            await recordNodeResultActivity({
              executionId: input.executionId,
              workflowId: input.workflowId,
              tenantId: input.tenantId,
              nodeId: node.id,
              nodeType: node.type,
              label: node.data?.label,
              status: 'WAITING',
              input: config,
              startedAt: nodeStartedAtIso,
              approval: {
                id: uuid4(),
                kind: 'step',
                title: node.data.label || 'Approval',
                // config is interpolated, so {{ }} in the message is resolved.
                details: { message: config.message ?? null },
                requestedAt: pendingApproval.requestedAt,
                expiresAt: approvalExpiresAt(requestedAtMs, timeoutDuration),
              },
            });

            // Wait for approval signal, rejection signal, or SLA timeout
            const conditionMet = await condition(
              () => approvedNodes.has(node.id) || rejectedNodes.has(node.id),
              timeoutDuration,
            );

            delete executionState.pendingApprovals[node.id];
            executionState.status = 'RUNNING';

            if (approvedNodes.has(node.id)) {
              const approvalData = approvedNodes.get(node.id)!;
              branchHandle = 'approved';
              nodeOutput = {
                decision: 'APPROVED',
                approvedBy: approvalData.approvedBy,
                comment: approvalData.comment,
              };
            } else if (rejectedNodes.has(node.id)) {
              const rejectionData = rejectedNodes.get(node.id)!;
              branchHandle = 'rejected';
              nodeOutput = {
                decision: 'REJECTED',
                rejectedBy: rejectionData.rejectedBy,
                reason: rejectionData.reason,
              };
            } else if (!conditionMet) {
              branchHandle = 'timeout';
              nodeOutput = {
                decision: 'TIMEOUT',
                reason: `Approval timed out after ${timeoutDuration}`,
              };
            }
            break;
          }

          case 'aiAgentNode': {
            const aiConfig = config as Partial<AiAgentNodeConfig>;
            const rawGoal = aiConfig.goal || '';
            const interpolatedGoal =
              interpolateObject({ goal: rawGoal }, context).goal || rawGoal;
            // Anyone holding a webhook's address can start its runs, so an
            // agent step there always waits for a person to approve its tools.
            const autoApprove =
              input.triggerType !== 'WEBHOOK' &&
              Boolean(aiConfig.autoApprove ?? node.data?.autoApprove ?? false);
            const timeoutDuration = agentApprovalTimeout(
              node.data?.timeoutDuration || aiConfig.timeoutDuration,
            );
            // Checked only when the task is empty, so runs that have one
            // record no marker. A run already in flight replays as before.
            if (
              !String(interpolatedGoal ?? '').trim() &&
              patched('agent-step-task-required')
            ) {
              throw new Error(
                'This AI agent step has no task. Open the step and say what the agent should do.',
              );
            }
            const agentId =
              typeof aiConfig.agentId === 'string' && aiConfig.agentId
                ? aiConfig.agentId
                : undefined;

            const childWorkflowId = `ai-agent-${input.executionId}-${node.id}`;
            const childConversationId = `auto-${input.executionId}-${node.id}`;

            activeAgentNodeId = node.id;
            activeAgentWorkflowId = childWorkflowId;
            const childResult = await executeChild(agentReActWorkflow, {
              workflowId: childWorkflowId,
              args: [
                {
                  organizationId: input.tenantId,
                  // Webhook and schedule runs have no actor; they act as the
                  // user who activated the automation.
                  userId: input.actorUserId ?? input.ownerUserId ?? '',
                  conversationId: childConversationId,
                  prompt: interpolatedGoal,
                  parentWorkflowId: workflowInfo().workflowId,
                  automationNodeId: node.id,
                  autoApprove,
                  // A named agent's tool list is the narrowing; a domain
                  // limit left on the step would hide tools it was given.
                  allowedDomains: agentId
                    ? undefined
                    : (aiConfig.allowedDomains ?? undefined),
                  approvalTimeout: timeoutDuration,
                  maxTurns: 10,
                  // What its tools change must not trigger automations.
                  automationExecutionId: input.executionId,
                  // The agent's tools narrow what `userId` may use; the
                  // activities look the agent up inside this tenant.
                  ...(agentId ? { agentId } : {}),
                },
              ],
            });
            activeAgentNodeId = undefined;
            activeAgentWorkflowId = undefined;
            delete executionState.pendingApprovals[node.id];
            executionState.status = 'RUNNING';

            if (childResult.status === 'AWAITING_APPROVAL') {
              branchHandle = 'approved';
              nodeOutput = {
                success: false,
                status: childResult.status,
                pendingAction: childResult.pendingAction,
                solution: childResult.finalResponse,
                stepsTaken: childResult.stepsExecuted,
                output: childResult,
              };
            } else if (childResult.status === 'REJECTED') {
              branchHandle = 'rejected';
              const rejectionData = rejectedNodes.get(node.id);
              nodeOutput = {
                success: false,
                approved: false,
                status: 'REJECTED',
                error: childResult.finalResponse,
                reason: childResult.finalResponse,
                ...(rejectionData?.rejectedBy
                  ? { rejectedBy: rejectionData.rejectedBy }
                  : {}),
                output: childResult,
              };
            } else if (childResult.status === 'TIMED_OUT') {
              branchHandle = 'timeout';
              nodeOutput = {
                success: false,
                approved: false,
                status: 'TIMEOUT',
                error: childResult.finalResponse,
                output: childResult,
              };
            } else if (childResult.status === 'FAILED') {
              branchHandle = 'rejected';
              nodeOutput = {
                success: false,
                status: childResult.status,
                error: childResult.finalResponse,
                output: childResult,
              };
            } else {
              const approvalData = approvedNodes.get(node.id);
              if (approvalData) branchHandle = 'approved';
              nodeOutput = {
                success: childResult.status === 'COMPLETED',
                ...(approvalData
                  ? {
                      approved: true,
                      approvedBy: approvalData.approvedBy,
                      comment: approvalData.comment,
                    }
                  : {}),
                status: childResult.status,
                solution: childResult.finalResponse,
                stepsTaken: childResult.stepsExecuted,
                output: childResult,
              };
            }
            // What the agent did, where the run history reads it.
            nodeOutput = {
              ...nodeOutput,
              ...(childResult.agent ? { agent: childResult.agent } : {}),
              ...(childResult.model ? { model: childResult.model } : {}),
              actions: childResult.actions ?? [],
            };
            break;
          }

          default:
            nodeOutput = { skipped: true, type: node.type };
        }

        const nodeEndTime = Date.now();
        const durationMs = nodeEndTime - nodeStartTime;

        executionState.nodeResults[node.id] = {
          status: 'SUCCESS',
          input: config,
          output: nodeOutput,
          startedAt: nodeStartedAtIso,
          finishedAt: new Date(nodeEndTime).toISOString(),
          durationMs,
        };

        await recordNodeResultActivity({
          executionId: input.executionId,
          workflowId: input.workflowId,
          tenantId: input.tenantId,
          nodeId: node.id,
          nodeType: node.type,
          label: node.data?.label,
          status: 'SUCCESS',
          input: config,
          output: nodeOutput,
          startedAt: nodeStartedAtIso,
          finishedAt: new Date(nodeEndTime).toISOString(),
          durationMs,
        });

        processedNodeIds.add(node.id);
      } catch (err: any) {
        const nodeEndTime = Date.now();
        const durationMs = nodeEndTime - nodeStartTime;
        nodeError = failureReason(err);

        executionState.nodeResults[node.id] = {
          status: 'FAILED',
          input: node.data?.config,
          error: nodeError,
          startedAt: nodeStartedAtIso,
          finishedAt: new Date(nodeEndTime).toISOString(),
          durationMs,
        };

        await recordNodeResultActivity({
          executionId: input.executionId,
          workflowId: input.workflowId,
          tenantId: input.tenantId,
          nodeId: node.id,
          nodeType: node.type,
          label: node.data?.label,
          status: 'FAILED',
          input: node.data?.config,
          error: nodeError,
          startedAt: nodeStartedAtIso,
          finishedAt: new Date(nodeEndTime).toISOString(),
          durationMs,
        });

        processedNodeIds.add(node.id);

        if (!node.data?.continueOnFail) {
          executionState.status = 'FAILED';
          executionState.finishedAt = new Date().toISOString();
          executionState.errorMessage = nodeError;
          return executionState;
        }
      }

      // Determine downstream targets based on branch handle
      const edgesFromNode = outgoingEdges.get(node.id) || [];
      let nextEdges: AutomationEdge[] = [];

      if (branchHandle) {
        nextEdges = edgesFromNode.filter(
          (e) =>
            e.sourceHandle === branchHandle ||
            (!e.sourceHandle && branchHandle === 'approved'),
        );
      } else {
        nextEdges = edgesFromNode;
      }

      for (const edge of nextEdges) {
        if (nodesById.has(edge.target)) {
          queue.push({
            nodeId: edge.target,
            previousOutput: nodeOutput,
          });
        }
      }
    }

    executionState.status = 'COMPLETED';
    executionState.finishedAt = new Date().toISOString();
    executionState.currentNodeId = null;

    return executionState;
  }

  // The run's final status is recorded here, so a run that throws out of
  // the DAG (or is cancelled) still closes its history row.
  try {
    const state = await runDag();
    if (patched('run-history-v1')) {
      await recordRunFinishedActivity({
        executionId: input.executionId,
        tenantId: input.tenantId,
        status: state.status === 'FAILED' ? 'FAILED' : 'COMPLETED',
        errorMessage: state.errorMessage ?? null,
        finishedAt: state.finishedAt ?? new Date().toISOString(),
      });
    }
    return state;
  } catch (err) {
    if (patched('run-history-v1')) {
      const cancelled = isCancellation(err);
      const recordFinished = () =>
        recordRunFinishedActivity({
          executionId: input.executionId,
          tenantId: input.tenantId,
          status: cancelled ? 'CANCELLED' : 'FAILED',
          errorMessage: cancelled ? null : failureReason(err),
          finishedAt: new Date().toISOString(),
        });
      // A cancelled scope refuses new activities, so record outside it.
      try {
        await (cancelled
          ? CancellationScope.nonCancellable(recordFinished)
          : recordFinished());
      } catch (recordErr) {
        // The run's own error is what matters: never let a failed record
        // replace it.
        log.warn(
          `Could not record the end of the run: ${failureReason(recordErr)}`,
          { executionId: input.executionId },
        );
      }
    }
    throw err;
  }
}
