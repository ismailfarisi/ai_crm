// Setup mocks before imports
const mockHandlers = new Map<any, Function>();
const mockActivities = {
  executeHttpActivity: jest.fn(),
  executeAiPromptActivity: jest.fn(),
  executeEmailActivity: jest.fn(),
  executeCodeTransformActivity: jest.fn(),
  executeCrmMutationActivity: jest.fn(),
  recordNodeResultActivity: jest.fn().mockResolvedValue({ recorded: true }),
  recordRunFinishedActivity: jest.fn().mockResolvedValue(undefined),
};
const mockExecuteChild = jest.fn();

jest.mock('@temporalio/workflow', () => {
  const handlers = new Map<any, Function>();
  const actual = jest.requireActual('@temporalio/workflow');
  return {
    ActivityFailure: actual.ActivityFailure,
    ApplicationFailure: actual.ApplicationFailure,
    CancelledFailure: actual.CancelledFailure,
    ChildWorkflowFailure: actual.ChildWorkflowFailure,
    isCancellation: actual.isCancellation,
    CancellationScope: {
      nonCancellable: (fn: () => Promise<unknown>) => fn(),
    },
    patched: () => true,
    log: {
      warn: (...args: any[]) => (global as any).__mockLog.warn(...args),
    },
    uuid4: () => 'approval-uuid',
    proxyActivities: () => ({
      executeHttpActivity: (...args: any[]) =>
        (global as any).__mockActivities.executeHttpActivity(...args),
      executeAiPromptActivity: (...args: any[]) =>
        (global as any).__mockActivities.executeAiPromptActivity(...args),
      executeEmailActivity: (...args: any[]) =>
        (global as any).__mockActivities.executeEmailActivity(...args),
      executeCodeTransformActivity: (...args: any[]) =>
        (global as any).__mockActivities.executeCodeTransformActivity(...args),
      executeCrmMutationActivity: (...args: any[]) =>
        (global as any).__mockActivities.executeCrmMutationActivity(...args),
      recordNodeResultActivity: (...args: any[]) =>
        (global as any).__mockActivities.recordNodeResultActivity(...args),
      recordRunFinishedActivity: (...args: any[]) =>
        (global as any).__mockActivities.recordRunFinishedActivity(...args),
    }),
    setHandler: (def: any, handler: Function) => {
      (global as any).__mockHandlers.set(def, handler);
    },
    condition: jest
      .fn()
      .mockImplementation(async (predicate: () => boolean) => {
        return predicate();
      }),
    sleep: jest.fn().mockResolvedValue(undefined),
    defineSignal: (name: string) => ({ name, type: 'signal' }),
    defineQuery: (name: string) => ({ name, type: 'query' }),
    executeChild: (...args: any[]) =>
      (global as any).__mockExecuteChild(...args),
    getExternalWorkflowHandle: () => ({ signal: jest.fn().mockResolvedValue(undefined) }),
    workflowInfo: () => ({ workflowId: 'parent-workflow' }),
  };
});

const mockLog = { warn: jest.fn() };
(global as any).__mockLog = mockLog;
(global as any).__mockActivities = mockActivities;
(global as any).__mockHandlers = mockHandlers;
(global as any).__mockExecuteChild = mockExecuteChild;

import {
  ActivityFailure,
  ApplicationFailure,
  CancelledFailure,
  ChildWorkflowFailure,
} from '@temporalio/workflow';
import { dynamicDagWorkflow } from './dynamic-dag.workflow';
import {
  approveNodeSignal,
  DynamicWorkflowInput,
  getExecutionStateQuery,
  rejectNodeSignal,
} from './interfaces';
import {
  agentApprovalRequestedSignal,
  agentReActWorkflow,
} from '@/modules/channels/workflows/agent-react.workflow';

describe('DynamicDagWorkflow', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockHandlers.clear();
    mockExecuteChild.mockReset();
  });

  it('should execute a linear DAG of trigger -> httpRequest -> crmMutate', async () => {
    mockActivities.executeHttpActivity.mockResolvedValue({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: { customerId: 'cust-123', plan: 'enterprise' },
    });

    mockActivities.executeCrmMutationActivity.mockResolvedValue({
      success: true,
      entity: 'contact',
      action: 'create',
      recordId: 'cnt-999',
      data: {},
    });

    const input: DynamicWorkflowInput = {
      executionId: 'exec-1',
      workflowId: 'wf-1',
      tenantId: 'tenant-1',
      triggerPayload: { webhookId: 'hook-1', email: 'boss@corp.com' },
      nodes: [
        {
          id: 'node-trigger',
          type: 'webhookTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Webhook Trigger', config: {} },
        },
        {
          id: 'node-http',
          type: 'httpRequestNode',
          position: { x: 100, y: 0 },
          data: {
            label: 'Fetch Details',
            config: {
              url: 'https://api.example.com/lookup/{{ $trigger.webhookId }}',
              method: 'GET',
            },
          },
        },
        {
          id: 'node-crm',
          type: 'crmMutateNode',
          position: { x: 200, y: 0 },
          data: {
            label: 'Create Contact',
            config: {
              entity: 'contact',
              action: 'create',
              data: {
                customerId: '{{ $node["Fetch Details"].json.customerId }}',
                email: '{{ $trigger.email }}',
              },
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'node-trigger', target: 'node-http' },
        { id: 'e2', source: 'node-http', target: 'node-crm' },
      ],
    };

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('COMPLETED');
    expect(mockActivities.executeHttpActivity).toHaveBeenCalledWith({
      url: 'https://api.example.com/lookup/hook-1',
      method: 'GET',
    });
    expect(mockActivities.executeCrmMutationActivity).toHaveBeenCalledWith({
      entity: 'contact',
      action: 'create',
      data: {
        customerId: 'cust-123',
        email: 'boss@corp.com',
      },
    }, expect.anything());
    expect(result.nodeResults['node-http'].status).toBe('SUCCESS');
    expect(result.nodeResults['node-crm'].status).toBe('SUCCESS');
  });

  it('should route along condition node true/false branch handles', async () => {
    mockActivities.executeEmailActivity.mockResolvedValue({
      success: true,
      messageId: 'email-1',
      to: 'vip@corp.com',
      sentAt: new Date().toISOString(),
    });

    const input: DynamicWorkflowInput = {
      executionId: 'exec-2',
      workflowId: 'wf-2',
      tenantId: 'tenant-1',
      triggerPayload: { amount: 5000 },
      nodes: [
        {
          id: 'trigger',
          type: 'manualTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Manual Trigger', config: {} },
        },
        {
          id: 'cond-1',
          type: 'conditionNode',
          position: { x: 100, y: 0 },
          data: {
            label: 'Is High Value',
            config: {
              expression: '$trigger.amount > 1000',
            },
          },
        },
        {
          id: 'email-high',
          type: 'sendEmailNode',
          position: { x: 200, y: -50 },
          data: {
            label: 'Send VIP Email',
            config: {
              to: 'vip@corp.com',
              subject: 'High Value Lead: ${{ $trigger.amount }}',
            },
          },
        },
        {
          id: 'email-low',
          type: 'sendEmailNode',
          position: { x: 200, y: 50 },
          data: {
            label: 'Send Standard Email',
            config: {
              to: 'standard@corp.com',
              subject: 'Standard Lead: ${{ $trigger.amount }}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'cond-1' },
        {
          id: 'e-true',
          source: 'cond-1',
          target: 'email-high',
          sourceHandle: 'true',
        },
        {
          id: 'e-false',
          source: 'cond-1',
          target: 'email-low',
          sourceHandle: 'false',
        },
      ],
    };

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('COMPLETED');
    expect(result.nodeResults['cond-1'].output).toEqual({ result: true });
    expect(mockActivities.executeEmailActivity).toHaveBeenCalledTimes(1);
    expect(mockActivities.executeEmailActivity).toHaveBeenCalledWith({
      to: 'vip@corp.com',
      subject: 'High Value Lead: $5000',
    }, expect.anything());
    expect(result.nodeResults['email-high'].status).toBe('SUCCESS');
    expect(result.nodeResults['email-low']).toBeUndefined();
  });

  it('should handle approval signals and route to approved branch', async () => {
    const { condition } = require('@temporalio/workflow');

    let approveSignalHandler: Function;
    const input: DynamicWorkflowInput = {
      executionId: 'exec-3',
      workflowId: 'wf-3',
      tenantId: 'tenant-1',
      triggerPayload: { dealId: 'deal-99' },
      nodes: [
        {
          id: 'trigger',
          type: 'manualTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Start', config: {} },
        },
        {
          id: 'approval-node',
          type: 'approvalNode',
          position: { x: 100, y: 0 },
          data: {
            label: 'Manager Approval',
            config: {},
            timeoutDuration: '1 day',
          },
        },
        {
          id: 'post-approval',
          type: 'sendEmailNode',
          position: { x: 200, y: 0 },
          data: {
            label: 'Send Confirmation',
            config: {
              to: 'team@corp.com',
              subject: 'Deal Approved',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'approval-node' },
        {
          id: 'e2',
          source: 'approval-node',
          target: 'post-approval',
          sourceHandle: 'approved',
        },
      ],
    };

    // Simulate approval signal during execution
    (condition as jest.Mock).mockImplementationOnce(async (predicate) => {
      approveSignalHandler = mockHandlers.get(approveNodeSignal)!;
      approveSignalHandler({
        nodeId: 'approval-node',
        approvedBy: 'manager@corp.com',
      });
      return predicate();
    });

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('COMPLETED');
    expect(result.nodeResults['approval-node'].output).toEqual({
      decision: 'APPROVED',
      approvedBy: 'manager@corp.com',
      comment: undefined,
    });
    expect(mockActivities.executeEmailActivity).toHaveBeenCalled();
  });

  it('should handle rejection signals and route to rejected branch', async () => {
    const { condition } = require('@temporalio/workflow');

    let rejectSignalHandler: Function;
    const input: DynamicWorkflowInput = {
      executionId: 'exec-3-rej',
      workflowId: 'wf-3-rej',
      tenantId: 'tenant-1',
      triggerPayload: { dealId: 'deal-100' },
      nodes: [
        {
          id: 'trigger',
          type: 'manualTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Start', config: {} },
        },
        {
          id: 'approval-node',
          type: 'approvalNode',
          position: { x: 100, y: 0 },
          data: {
            label: 'Manager Approval',
            config: {},
            timeoutDuration: '1 day',
          },
        },
        {
          id: 'post-rejection',
          type: 'sendEmailNode',
          position: { x: 200, y: 0 },
          data: {
            label: 'Send Rejection Alert',
            config: {
              to: 'team@corp.com',
              subject: 'Deal Rejected',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'approval-node' },
        {
          id: 'e2',
          source: 'approval-node',
          target: 'post-rejection',
          sourceHandle: 'rejected',
        },
      ],
    };

    (condition as jest.Mock).mockImplementationOnce(async (predicate) => {
      rejectSignalHandler = mockHandlers.get(rejectNodeSignal)!;
      rejectSignalHandler({
        nodeId: 'approval-node',
        rejectedBy: 'vp@corp.com',
        reason: 'Budget exceeded',
      });
      return predicate();
    });

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('COMPLETED');
    expect(result.nodeResults['approval-node'].output).toEqual({
      decision: 'REJECTED',
      rejectedBy: 'vp@corp.com',
      reason: 'Budget exceeded',
    });
    expect(mockActivities.executeEmailActivity).toHaveBeenCalled();
  });

  it('should handle SLA timeout and route to timeout branch', async () => {
    const { condition } = require('@temporalio/workflow');

    const input: DynamicWorkflowInput = {
      executionId: 'exec-3-timeout',
      workflowId: 'wf-3-timeout',
      tenantId: 'tenant-1',
      triggerPayload: { dealId: 'deal-101' },
      nodes: [
        {
          id: 'trigger',
          type: 'manualTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Start', config: {} },
        },
        {
          id: 'approval-node',
          type: 'approvalNode',
          position: { x: 100, y: 0 },
          data: {
            label: 'Manager Approval',
            config: {},
            timeoutDuration: '12 hours',
          },
        },
        {
          id: 'timeout-alert',
          type: 'sendEmailNode',
          position: { x: 200, y: 0 },
          data: {
            label: 'Send Timeout Notification',
            config: {
              to: 'escalations@corp.com',
              subject: 'Approval Timed Out',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'approval-node' },
        {
          id: 'e2',
          source: 'approval-node',
          target: 'timeout-alert',
          sourceHandle: 'timeout',
        },
      ],
    };

    // Simulate timeout (condition returns false)
    (condition as jest.Mock).mockResolvedValueOnce(false);

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('COMPLETED');
    expect(result.nodeResults['approval-node'].output).toEqual({
      decision: 'TIMEOUT',
      reason: 'Approval timed out after 12 hours',
    });
    expect(mockActivities.executeEmailActivity).toHaveBeenCalled();
  });

  it('should execute aiPromptNode, transformNode, and delayNode in workflow', async () => {
    mockActivities.executeAiPromptActivity.mockResolvedValue({
      text: 'Summary of lead notes: Qualified Enterprise prospect',
      completion: 'Summary of lead notes: Qualified Enterprise prospect',
    });
    mockActivities.executeCodeTransformActivity.mockResolvedValue({
      output: { leadScore: 95, tier: 'TIER_1' },
    });

    const input: DynamicWorkflowInput = {
      executionId: 'exec-ai-trans',
      workflowId: 'wf-ai-trans',
      tenantId: 'tenant-1',
      triggerPayload: { rawNotes: 'Customer has 500 seats and $100k budget.' },
      nodes: [
        {
          id: 'trigger',
          type: 'webhookTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Inbound Webhook', config: {} },
        },
        {
          id: 'ai-node',
          type: 'aiPromptNode',
          position: { x: 100, y: 0 },
          data: {
            label: 'AI Summary',
            config: {
              prompt: 'Summarize: {{ $trigger.rawNotes }}',
            },
          },
        },
        {
          id: 'transform-node',
          type: 'transformNode',
          position: { x: 200, y: 0 },
          data: {
            label: 'Calculate Score',
            config: {
              code: 'return { leadScore: 95, tier: "TIER_1" };',
            },
          },
        },
        {
          id: 'delay-node',
          type: 'delayNode',
          position: { x: 300, y: 0 },
          data: {
            label: 'Wait 5 minutes',
            config: { duration: '5 minutes' },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'ai-node' },
        { id: 'e2', source: 'ai-node', target: 'transform-node' },
        { id: 'e3', source: 'transform-node', target: 'delay-node' },
      ],
    };

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('COMPLETED');
    expect(mockActivities.executeAiPromptActivity).toHaveBeenCalledWith({
      prompt: 'Summarize: Customer has 500 seats and $100k budget.',
    }, expect.anything());
    expect(mockActivities.executeCodeTransformActivity).toHaveBeenCalled();
    expect(result.nodeResults['ai-node'].status).toBe('SUCCESS');
    expect(result.nodeResults['transform-node'].status).toBe('SUCCESS');
    expect(result.nodeResults['delay-node'].status).toBe('SUCCESS');
  });

  it('should support getExecutionStateQuery query handler', async () => {
    const input: DynamicWorkflowInput = {
      executionId: 'exec-query',
      workflowId: 'wf-query',
      tenantId: 'tenant-1',
      triggerPayload: { test: true },
      nodes: [
        {
          id: 'trigger',
          type: 'manualTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Start', config: {} },
        },
      ],
      edges: [],
    };

    const workflowPromise = dynamicDagWorkflow(input);

    const queryHandler = mockHandlers.get(getExecutionStateQuery);
    expect(queryHandler).toBeDefined();

    const currentState = queryHandler!();
    expect(currentState.executionId).toBe('exec-query');
    expect(currentState.status).toBeDefined();

    const result = await workflowPromise;
    expect(result.status).toBe('COMPLETED');
  });

  it('should fail workflow on node failure when continueOnFail is false', async () => {
    mockActivities.executeHttpActivity.mockRejectedValue(
      new Error('500 Internal Server Error'),
    );

    const input: DynamicWorkflowInput = {
      executionId: 'exec-4',
      workflowId: 'wf-4',
      tenantId: 'tenant-1',
      triggerPayload: {},
      nodes: [
        {
          id: 'trigger',
          type: 'manualTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Start', config: {} },
        },
        {
          id: 'http-fail',
          type: 'httpRequestNode',
          position: { x: 100, y: 0 },
          data: {
            label: 'Failing HTTP',
            config: { url: 'https://invalid.url' },
            continueOnFail: false,
          },
        },
      ],
      edges: [{ id: 'e1', source: 'trigger', target: 'http-fail' }],
    };

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('FAILED');
    expect(result.errorMessage).toBe('500 Internal Server Error');
    expect(result.nodeResults['http-fail'].status).toBe('FAILED');
  });

  it('should continue workflow on node failure when continueOnFail is true', async () => {
    mockActivities.executeHttpActivity.mockRejectedValue(
      new Error('404 Not Found'),
    );
    mockActivities.executeEmailActivity.mockResolvedValue({ success: true });

    const input: DynamicWorkflowInput = {
      executionId: 'exec-5',
      workflowId: 'wf-5',
      tenantId: 'tenant-1',
      triggerPayload: {},
      nodes: [
        {
          id: 'trigger',
          type: 'manualTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Start', config: {} },
        },
        {
          id: 'http-fail',
          type: 'httpRequestNode',
          position: { x: 100, y: 0 },
          data: {
            label: 'Failing HTTP',
            config: { url: 'https://invalid.url' },
            continueOnFail: true,
          },
        },
        {
          id: 'fallback-email',
          type: 'sendEmailNode',
          position: { x: 200, y: 0 },
          data: {
            label: 'Send Alert',
            config: { to: 'admin@corp.com', subject: 'Workflow executed' },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'http-fail' },
        { id: 'e2', source: 'http-fail', target: 'fallback-email' },
      ],
    };

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('COMPLETED');
    expect(result.nodeResults['http-fail'].status).toBe('FAILED');
    expect(result.nodeResults['fallback-email'].status).toBe('SUCCESS');
  });

  describe('aiAgentNode acting user', () => {
    const run = async (extra: Partial<DynamicWorkflowInput>) => {
      mockExecuteChild.mockResolvedValueOnce({
        status: 'COMPLETED',
        finalResponse: 'done',
        stepsExecuted: 1,
      });
      await dynamicDagWorkflow({
        executionId: 'exec-who',
        workflowId: 'wf-who',
        tenantId: 'tenant-1',
        triggerPayload: {},
        nodes: [
          {
            id: 'trigger',
            type: 'webhookTrigger',
            position: { x: 0, y: 0 },
            data: { label: 'T', config: {} },
          },
          {
            id: 'agent',
            type: 'aiAgentNode',
            position: { x: 100, y: 0 },
            data: { label: 'A', config: { goal: 'do it' } },
          },
        ],
        edges: [{ id: 'e1', source: 'trigger', target: 'agent' }],
        ...extra,
      } as DynamicWorkflowInput);
      const calls = mockExecuteChild.mock.calls;
      return calls[calls.length - 1][1].args[0].userId;
    };

    it('uses actorUserId when set', async () => {
      expect(await run({ actorUserId: 'actor', ownerUserId: 'owner' })).toBe(
        'actor',
      );
    });

    it('falls back to ownerUserId when nobody triggered the run', async () => {
      expect(await run({ ownerUserId: 'owner' })).toBe('owner');
    });

    it('ignores event.actorUserId inside the trigger payload', async () => {
      expect(
        await run({
          ownerUserId: 'owner',
          triggerPayload: { event: { actorUserId: 'spoofed' } },
        }),
      ).toBe('owner');
    });
  });

  describe('aiAgentNode auto-approve', () => {
    const autoApproveFor = async (
      triggerType: DynamicWorkflowInput['triggerType'],
      nodeAutoApprove: boolean,
    ) => {
      mockExecuteChild.mockResolvedValueOnce({
        status: 'COMPLETED',
        finalResponse: 'done',
        stepsExecuted: 1,
      });
      await dynamicDagWorkflow({
        executionId: 'exec-auto',
        workflowId: 'wf-auto',
        tenantId: 'tenant-1',
        ownerUserId: 'owner',
        triggerPayload: {},
        ...(triggerType ? { triggerType } : {}),
        nodes: [
          {
            id: 'trigger',
            type: 'webhookTrigger',
            position: { x: 0, y: 0 },
            data: { label: 'T', config: {} },
          },
          {
            id: 'agent',
            type: 'aiAgentNode',
            position: { x: 100, y: 0 },
            data: {
              label: 'A',
              config: { goal: 'do it', autoApprove: nodeAutoApprove },
            },
          },
        ],
        edges: [{ id: 'e1', source: 'trigger', target: 'agent' }],
      } as DynamicWorkflowInput);
      const calls = mockExecuteChild.mock.calls;
      return calls[calls.length - 1][1].args[0].autoApprove;
    };

    it('a webhook run never auto-approves, whatever the step says', async () => {
      expect(await autoApproveFor('WEBHOOK', true)).toBe(false);
    });

    it.each(['MANUAL', 'CRM_EVENT', 'SCHEDULE', undefined] as const)(
      'a %s run keeps the step setting',
      async (triggerType) => {
        expect(await autoApproveFor(triggerType, true)).toBe(true);
        expect(await autoApproveFor(triggerType, false)).toBe(false);
      },
    );
  });

  describe('aiAgentNode agent and task', () => {
    const runStep = async (
      config: Record<string, unknown>,
      opts: {
        triggerPayload?: Record<string, unknown>;
        childResult?: Record<string, unknown>;
        data?: Record<string, unknown>;
      } = {},
    ) => {
      mockExecuteChild.mockReset();
      mockExecuteChild.mockResolvedValue(
        opts.childResult ?? { status: 'COMPLETED', finalResponse: 'done', stepsExecuted: 1 },
      );
      const result = await dynamicDagWorkflow({
        executionId: 'exec-agent',
        workflowId: 'wf-agent',
        tenantId: 'tenant-1',
        ownerUserId: 'owner',
        triggerType: 'CRM_EVENT',
        triggerPayload: opts.triggerPayload ?? {},
        nodes: [
          {
            id: 'trigger',
            type: 'crmEventTrigger',
            position: { x: 0, y: 0 },
            data: { label: 'T', config: {} },
          },
          {
            id: 'agent',
            type: 'aiAgentNode',
            position: { x: 100, y: 0 },
            data: { label: 'Chase quote', config, ...opts.data },
          },
        ],
        edges: [{ id: 'e1', source: 'trigger', target: 'agent' }],
      } as DynamicWorkflowInput);
      const childInput = mockExecuteChild.mock.calls[0]?.[1].args[0];
      return { result, childInput };
    };

    it('runs as the chosen agent, inside the run\'s organisation and as the run\'s user', async () => {
      const { childInput } = await runStep({ goal: 'Chase it', agentId: 'agent-1' });

      expect(childInput).toEqual(
        expect.objectContaining({
          agentId: 'agent-1',
          organizationId: 'tenant-1',
          userId: 'owner',
          prompt: 'Chase it',
          autoApprove: false,
        }),
      );
    });

    it('a step with no agent runs the general assistant, within the step\'s domains', async () => {
      const { childInput } = await runStep({
        goal: 'Chase it',
        agentId: null,
        allowedDomains: ['SALES', 'GENERAL'],
      });

      expect(childInput).not.toHaveProperty('agentId');
      expect(childInput.allowedDomains).toEqual(['SALES', 'GENERAL']);
    });

    it.each([[['SALES', 'GENERAL']], [null]])(
      'a named agent is not limited by the step\'s domains (%p)',
      async (allowedDomains) => {
        const { childInput } = await runStep({ goal: 'Chase it', agentId: 'agent-1', allowedDomains });

        expect(childInput.allowedDomains).toBeUndefined();
      },
    );

    it('fills the task with data from the trigger and earlier steps', async () => {
      const { childInput } = await runStep(
        { goal: 'Follow up quote {{ $trigger.quote.number }} for {{ $json.quote.customer }}' },
        { triggerPayload: { quote: { number: 'Q-104', customer: 'Al Noor Packaging' } } },
      );

      expect(childInput.prompt).toBe('Follow up quote Q-104 for Al Noor Packaging');
    });

    it.each([[''], ['   '], [undefined]])(
      'fails the step and starts no agent when the task is %p',
      async (goal) => {
        const { result } = await runStep({ goal, agentId: 'agent-1' });

        expect(mockExecuteChild).not.toHaveBeenCalled();
        expect(result.status).toBe('FAILED');
        expect(result.nodeResults.agent.status).toBe('FAILED');
        expect(result.nodeResults.agent.error).toBe(
          'This AI agent step has no task. Open the step and say what the agent should do.',
        );
      },
    );

    it.each([
      ['30m', '1800000 milliseconds'],
      ['24h', '86400000 milliseconds'],
      ['2 hours', '2 hours'],
      ['3 days', '3 days'],
      ['soon', '3 days'],
      [undefined, '3 days'],
    ])('passes the approval wait %p to the agent as %p', async (timeoutDuration, expected) => {
      const { childInput } = await runStep({ goal: 'Chase it', timeoutDuration });

      expect(childInput.approvalTimeout).toBe(expected);
    });

    it('records who the step ran as and what it did', async () => {
      const actions = [
        { tool: 'quote.lookup', status: 'DONE', summary: 'Q-104 is a draft', changedData: false },
        { tool: 'quote.send', status: 'DONE', summary: 'Sent Q-104', changedData: true, approved: true },
      ];
      const { result } = await runStep(
        { goal: 'Chase it', agentId: 'agent-1' },
        {
          childResult: {
            status: 'COMPLETED',
            finalResponse: 'Sent Q-104.',
            stepsExecuted: 2,
            agent: { id: 'agent-1', name: 'Quote chaser' },
            model: 'model-x',
            actions,
          },
        },
      );

      expect(result.nodeResults.agent.output).toEqual(
        expect.objectContaining({
          success: true,
          solution: 'Sent Q-104.',
          agent: { id: 'agent-1', name: 'Quote chaser' },
          model: 'model-x',
          actions,
        }),
      );
      const recorded = mockActivities.recordNodeResultActivity.mock.calls
        .map((call) => call[0])
        .filter((row) => row.nodeId === 'agent' && row.status === 'SUCCESS');
      expect(recorded[recorded.length - 1].output.actions).toEqual(actions);
    });

    it('records what was done before a rejected change', async () => {
      const actions = [
        { tool: 'quote.send', status: 'REJECTED', summary: 'Not done, it was rejected: Send Q-104', changedData: false },
      ];
      const { result } = await runStep(
        { goal: 'Chase it' },
        { childResult: { status: 'REJECTED', finalResponse: 'Action quote.send was rejected', stepsExecuted: 1, actions } },
      );

      expect(result.nodeResults.agent.output).toEqual(
        expect.objectContaining({ status: 'REJECTED', actions }),
      );
    });
  });

  it('should execute agentReActWorkflow child workflow for aiAgentNode and pass result to downstream nodes via $json', async () => {
    mockActivities.executeEmailActivity.mockResolvedValue({
      success: true,
      messageId: 'email-ai-agent',
      to: 'client@acme.com',
      sentAt: new Date().toISOString(),
    });

    mockExecuteChild.mockResolvedValueOnce({
      status: 'COMPLETED',
      finalResponse: 'Refund of $100 has been processed successfully.',
      stepsExecuted: 4,
    });

    const input: DynamicWorkflowInput = {
      executionId: 'exec-ai-1',
      workflowId: 'wf-ai-1',
      tenantId: 'tenant-1',
      actorUserId: 'user-ai-1',
      triggerPayload: { customerName: 'Acme Corp', issue: 'Overbilling inquiry' },
      nodes: [
        {
          id: 'trigger',
          type: 'webhookTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Webhook Trigger', config: {} },
        },
        {
          id: 'node-ai-agent',
          type: 'aiAgentNode',
          position: { x: 100, y: 0 },
          data: {
            label: 'Support Agent',
            config: {
              goal: 'Resolve issue for {{ $trigger.customerName }}: {{ $trigger.issue }}',
              autoApprove: true,
            },
          },
        },
        {
          id: 'node-downstream-email',
          type: 'sendEmailNode',
          position: { x: 200, y: 0 },
          data: {
            label: 'Notify Client',
            config: {
              to: 'client@acme.com',
              subject: 'Agent Resolution: {{ $json.solution }}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'node-ai-agent' },
        { id: 'e2', source: 'node-ai-agent', target: 'node-downstream-email' },
      ],
    };

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('COMPLETED');
    expect(mockExecuteChild).toHaveBeenCalledWith(agentReActWorkflow, {
      workflowId: 'ai-agent-exec-ai-1-node-ai-agent',
      args: [
        {
          organizationId: 'tenant-1',
          userId: 'user-ai-1',
          conversationId: 'auto-exec-ai-1-node-ai-agent',
          prompt: 'Resolve issue for Acme Corp: Overbilling inquiry',
          parentWorkflowId: 'parent-workflow',
          automationNodeId: 'node-ai-agent',
          autoApprove: true,
          allowedDomains: undefined,
          approvalTimeout: '3 days',
          maxTurns: 10,
          // Its tools run as this execution, so they trigger no automations.
          automationExecutionId: 'exec-ai-1',
        },
      ],
    });
    expect(result.nodeResults['node-ai-agent'].status).toBe('SUCCESS');
    expect(result.nodeResults['node-ai-agent'].output).toEqual({
      success: true,
      status: 'COMPLETED',
      solution: 'Refund of $100 has been processed successfully.',
      stepsTaken: 4,
      output: {
        status: 'COMPLETED',
        finalResponse: 'Refund of $100 has been processed successfully.',
        stepsExecuted: 4,
      },
      actions: [],
    });
    expect(mockActivities.executeEmailActivity).toHaveBeenCalledWith({
      to: 'client@acme.com',
      subject: 'Agent Resolution: Refund of $100 has been processed successfully.',
    }, expect.anything());
  });

  it('should pause on aiAgentNode awaiting approval, record waiting result, and resume on approveNodeSignal', async () => {
    mockActivities.executeEmailActivity.mockResolvedValue({
      success: true,
      messageId: 'email-approved',
      to: 'ops@acme.com',
      sentAt: new Date().toISOString(),
    });

    mockExecuteChild.mockImplementationOnce(async () => {
      await mockHandlers.get(agentApprovalRequestedSignal)!({
        nodeId: 'node-ai-agent-approval',
        tool: { id: 'call-1', name: 'payoutBatch', args: { amount: 10000 } },
        preview: { summary: 'Prepared batch payout of $10,000.' },
      });
      const pendingState = mockHandlers.get(getExecutionStateQuery)!();
      expect(pendingState.status).toBe('WAITING_APPROVAL');
      expect(
        pendingState.nodeResults['node-ai-agent-approval'].output,
      ).toEqual({
        pendingAction: {
          tool: { id: 'call-1', name: 'payoutBatch', args: { amount: 10000 } },
          preview: { summary: 'Prepared batch payout of $10,000.' },
        },
      });
      await mockHandlers.get(approveNodeSignal)!({
        nodeId: 'node-ai-agent-approval',
        approvedBy: 'lead-ops@corp.com',
        comment: 'Payout verified',
      });
      return {
        status: 'COMPLETED',
        finalResponse: 'Prepared batch payout of $10,000.',
        stepsExecuted: 2,
      };
    });

    const input: DynamicWorkflowInput = {
      executionId: 'exec-ai-2',
      workflowId: 'wf-ai-2',
      tenantId: 'tenant-1',
      triggerPayload: {},
      nodes: [
        {
          id: 'trigger',
          type: 'manualTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Start', config: {} },
        },
        {
          id: 'node-ai-agent-approval',
          type: 'aiAgentNode',
          position: { x: 100, y: 0 },
          data: {
            label: 'Finance Agent',
            config: {
              goal: 'Execute batch payout',
              autoApprove: false,
              timeoutDuration: '2 days',
            },
          },
        },
        {
          id: 'node-on-approved',
          type: 'sendEmailNode',
          position: { x: 200, y: 0 },
          data: {
            label: 'Send Payout Notification',
            config: {
              to: 'ops@acme.com',
              subject: 'Payout Executed: {{ $json.solution }}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'node-ai-agent-approval' },
        {
          id: 'e2',
          source: 'node-ai-agent-approval',
          target: 'node-on-approved',
          sourceHandle: 'approved',
        },
      ],
    };

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('COMPLETED');
    expect(mockActivities.recordNodeResultActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: 'node-ai-agent-approval',
        status: 'WAITING',
        output: {
          pendingAction: {
            tool: { id: 'call-1', name: 'payoutBatch', args: { amount: 10000 } },
            preview: { summary: 'Prepared batch payout of $10,000.' },
          },
        },
      }),
    );
    expect(result.nodeResults['node-ai-agent-approval'].status).toBe('SUCCESS');
    expect(result.nodeResults['node-ai-agent-approval'].output).toEqual(
      expect.objectContaining({
        success: true,
        approved: true,
        solution: 'Prepared batch payout of $10,000.',
        approvedBy: 'lead-ops@corp.com',
      }),
    );
    expect(mockActivities.executeEmailActivity).toHaveBeenCalledWith({
      to: 'ops@acme.com',
      subject: 'Payout Executed: Prepared batch payout of $10,000.',
    }, expect.anything());
  });

  it('should handle rejectNodeSignal on aiAgentNode and route to rejected branch', async () => {
    mockActivities.executeEmailActivity.mockResolvedValue({
      success: true,
      messageId: 'email-rejected',
      to: 'audit@acme.com',
      sentAt: new Date().toISOString(),
    });

    mockExecuteChild.mockImplementationOnce(async () => {
      await mockHandlers.get(agentApprovalRequestedSignal)!({
        nodeId: 'node-ai-agent-reject',
        tool: { id: 'call-2', name: 'dropSchema', args: {} },
        preview: {},
      });
      await mockHandlers.get(rejectNodeSignal)!({
        nodeId: 'node-ai-agent-reject',
        rejectedBy: 'sec-ops@corp.com',
        reason: 'Operation forbidden by policy',
      });
      return {
        status: 'REJECTED',
        finalResponse: 'Operation forbidden by policy',
        stepsExecuted: 1,
      };
    });

    const input: DynamicWorkflowInput = {
      executionId: 'exec-ai-3',
      workflowId: 'wf-ai-3',
      tenantId: 'tenant-1',
      triggerPayload: {},
      nodes: [
        {
          id: 'trigger',
          type: 'manualTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Start', config: {} },
        },
        {
          id: 'node-ai-agent-reject',
          type: 'aiAgentNode',
          position: { x: 100, y: 0 },
          data: {
            label: 'Data Purge Agent',
            config: {
              goal: 'Purge old records',
              autoApprove: false,
            },
          },
        },
        {
          id: 'node-on-rejected',
          type: 'sendEmailNode',
          position: { x: 200, y: 0 },
          data: {
            label: 'Send Rejection Audit',
            config: {
              to: 'audit@acme.com',
              subject: 'Agent Rejected: {{ $json.reason }}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'node-ai-agent-reject' },
        {
          id: 'e2',
          source: 'node-ai-agent-reject',
          target: 'node-on-rejected',
          sourceHandle: 'rejected',
        },
      ],
    };

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('COMPLETED');
    expect(result.nodeResults['node-ai-agent-reject'].status).toBe('SUCCESS');
    expect(result.nodeResults['node-ai-agent-reject'].output).toEqual(
      expect.objectContaining({
        approved: false,
        error: 'Operation forbidden by policy',
        rejectedBy: 'sec-ops@corp.com',
      }),
    );
    expect(mockActivities.executeEmailActivity).toHaveBeenCalledWith({
      to: 'audit@acme.com',
      subject: 'Agent Rejected: Operation forbidden by policy',
    }, expect.anything());
  });

  it('should handle SLA timeout on aiAgentNode approval and route to timeout branch', async () => {
    mockActivities.executeEmailActivity.mockResolvedValue({
      success: true,
      messageId: 'email-timeout',
      to: 'escalations@corp.com',
      sentAt: new Date().toISOString(),
    });

    mockExecuteChild.mockImplementationOnce(async () => {
      await mockHandlers.get(agentApprovalRequestedSignal)!({
        nodeId: 'node-ai-agent-timeout',
        tool: { id: 'call-3', name: 'issueLicense', args: {} },
        preview: {},
      });
      return {
        status: 'TIMED_OUT',
        finalResponse: 'Approval for issueLicense timed out.',
        stepsExecuted: 2,
      };
    });

    const input: DynamicWorkflowInput = {
      executionId: 'exec-ai-4',
      workflowId: 'wf-ai-4',
      tenantId: 'tenant-1',
      triggerPayload: {},
      nodes: [
        {
          id: 'trigger',
          type: 'manualTrigger',
          position: { x: 0, y: 0 },
          data: { label: 'Start', config: {} },
        },
        {
          id: 'node-ai-agent-timeout',
          type: 'aiAgentNode',
          position: { x: 100, y: 0 },
          data: {
            label: 'License Agent',
            config: {
              goal: 'Issue license',
              autoApprove: false,
              timeoutDuration: '1 hour',
            },
          },
        },
        {
          id: 'node-on-timeout',
          type: 'sendEmailNode',
          position: { x: 200, y: 0 },
          data: {
            label: 'Send SLA Breach',
            config: {
              to: 'escalations@corp.com',
              subject: 'Agent Approval Timed Out',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'node-ai-agent-timeout' },
        {
          id: 'e2',
          source: 'node-ai-agent-timeout',
          target: 'node-on-timeout',
          sourceHandle: 'timeout',
        },
      ],
    };

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('COMPLETED');
    expect(result.nodeResults['node-ai-agent-timeout'].status).toBe('SUCCESS');
    expect(result.nodeResults['node-ai-agent-timeout'].output).toEqual(
      expect.objectContaining({
        status: 'TIMEOUT',
        approved: false,
      }),
    );
    expect(mockActivities.executeEmailActivity).toHaveBeenCalledWith({
      to: 'escalations@corp.com',
      subject: 'Agent Approval Timed Out',
    }, expect.anything());
  });
  it('passes the action context to email, AI and CRM activities', async () => {
    mockActivities.executeAiPromptActivity.mockResolvedValue({
      text: 'Hello',
      model: 'm',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    mockActivities.executeEmailActivity.mockResolvedValue({ sent: ['a@b.co'], provider: 'p' });
    mockActivities.executeCrmMutationActivity.mockResolvedValue({
      entity: 'contact',
      action: 'update',
      recordId: 'c1',
      record: {},
    });

    const input: DynamicWorkflowInput = {
      executionId: 'exec-ctx',
      workflowId: 'wf-1',
      workflowName: 'Overdue',
      ownerUserId: 'u-owner',
      tenantId: 'tenant-1',
      triggerPayload: {},
      nodes: [
        { id: 'trig', type: 'manualTrigger', position: { x: 0, y: 0 }, data: { label: 'Go', config: {} } },
        { id: 'ai', type: 'aiPromptNode', position: { x: 0, y: 0 }, data: { label: 'Draft', config: { prompt: 'write' } } },
        {
          id: 'mail',
          type: 'sendEmailNode',
          position: { x: 0, y: 0 },
          data: { label: 'Mail', config: { to: 'a@b.co', subject: 'Hi', body: '{{ $json.text }}' } },
        },
        {
          id: 'crm',
          type: 'crmMutateNode',
          position: { x: 0, y: 0 },
          data: { label: 'Crm', config: { entity: 'contact', action: 'update', recordId: 'c1' } },
        },
      ],
      edges: [
        { id: 'e1', source: 'trig', target: 'ai' },
        { id: 'e2', source: 'ai', target: 'mail' },
        { id: 'e3', source: 'mail', target: 'crm' },
      ],
    };

    const result = await dynamicDagWorkflow(input);

    expect(result.status).toBe('COMPLETED');
    expect(mockActivities.executeEmailActivity).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'a@b.co', subject: 'Hi', body: 'Hello' }),
      expect.objectContaining({
        ownerUserId: 'u-owner',
        nodeId: 'mail',
        executionId: 'exec-ctx',
        workflowName: 'Overdue',
        aiWritten: true,
      }),
    );
    expect(mockActivities.executeAiPromptActivity).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: 'write' }),
      expect.objectContaining({ nodeId: 'ai', aiWritten: false }),
    );
    expect(mockActivities.executeCrmMutationActivity).toHaveBeenCalledWith(
      expect.objectContaining({ entity: 'contact' }),
      expect.objectContaining({ nodeId: 'crm', tenantId: 'tenant-1', workflowId: 'wf-1' }),
    );
  });

  it('delay honours durationMs', async () => {
    const { sleep } = jest.requireMock('@temporalio/workflow');
    const result = await dynamicDagWorkflow({
      executionId: 'exec-delay',
      workflowId: 'wf-1',
      tenantId: 'tenant-1',
      triggerPayload: {},
      nodes: [
        { id: 'trig', type: 'manualTrigger', position: { x: 0, y: 0 }, data: { label: 'Go', config: {} } },
        { id: 'delay', type: 'delayNode', position: { x: 0, y: 0 }, data: { label: 'Wait', config: { durationMs: '2500' } } },
      ],
      edges: [{ id: 'e1', source: 'trig', target: 'delay' }],
    });

    expect(sleep).toHaveBeenCalledWith(2500);
    expect(result.nodeResults.delay.output.duration).toBe(2500);
  });

  it.each([
    [{ durationMs: '', duration: '', delay: '3s' }, '3s'],
    [{ durationMs: '', duration: '5000' }, 5000],
    [{ durationMs: '', duration: '', delay: '' }, '1s'],
    [{ durationMs: '' }, '1s'],
    // What older builds of the editor saved: minutes, which used to be ignored.
    [{ delayMinutes: 5 }, 300000],
    [{ delayMinutes: 5, duration: '1 day' }, '1 day'],
  ])('delay treats empty strings as unset: %j', async (config, expected) => {
    const { sleep } = jest.requireMock('@temporalio/workflow');
    const result = await dynamicDagWorkflow({
      executionId: 'exec-delay-empty',
      workflowId: 'wf-1',
      tenantId: 'tenant-1',
      triggerPayload: {},
      nodes: [
        { id: 'trig', type: 'manualTrigger', position: { x: 0, y: 0 }, data: { label: 'Go', config: {} } },
        { id: 'delay', type: 'delayNode', position: { x: 0, y: 0 }, data: { label: 'Wait', config } },
      ],
      edges: [{ id: 'e1', source: 'trig', target: 'delay' }],
    });

    expect(sleep).toHaveBeenCalledWith(expected);
    expect(result.nodeResults.delay.output.duration).toBe(expected);
  });

  it("keeps the step's own failure reason, not Temporal's wrapper", async () => {
    const reason =
      "AI isn't set up for this workspace. Ask an admin to add a model in Settings → AI.";
    mockActivities.executeAiPromptActivity.mockRejectedValue(
      new ActivityFailure(
        'Activity task failed',
        'executeAiPromptActivity',
        '1',
        undefined as any,
        'worker',
        ApplicationFailure.nonRetryable(reason),
      ),
    );

    const result = await dynamicDagWorkflow({
      executionId: 'exec-cause',
      workflowId: 'wf-1',
      tenantId: 'tenant-1',
      triggerPayload: {},
      nodes: [
        { id: 'trig', type: 'manualTrigger', position: { x: 0, y: 0 }, data: { label: 'Go', config: {} } },
        { id: 'ai', type: 'aiPromptNode', position: { x: 0, y: 0 }, data: { label: 'Draft', config: { prompt: 'hi' } } },
      ],
      edges: [{ id: 'e1', source: 'trig', target: 'ai' }],
    });

    expect(result.status).toBe('FAILED');
    expect(result.nodeResults.ai.error).toBe(reason);
    expect(result.errorMessage).toBe(reason);
    expect(mockActivities.recordNodeResultActivity).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: 'ai', status: 'FAILED', error: reason }),
    );
  });

  it('keeps the innermost reason through a failed child workflow', async () => {
    mockExecuteChild.mockRejectedValue(
      new ChildWorkflowFailure(
        'default',
        { workflowId: 'child', runId: 'r' } as any,
        'agentReActWorkflow',
        undefined as any,
        new ActivityFailure(
          'Activity task failed',
          'runAgentStep',
          '2',
          undefined as any,
          'worker',
          ApplicationFailure.nonRetryable('The model refused the request'),
        ),
      ),
    );

    const result = await dynamicDagWorkflow({
      executionId: 'exec-child-cause',
      workflowId: 'wf-1',
      tenantId: 'tenant-1',
      triggerPayload: {},
      nodes: [
        { id: 'trig', type: 'manualTrigger', position: { x: 0, y: 0 }, data: { label: 'Go', config: {} } },
        { id: 'agent', type: 'aiAgentNode', position: { x: 0, y: 0 }, data: { label: 'Agent', config: { goal: 'do it' } } },
      ],
      edges: [{ id: 'e1', source: 'trig', target: 'agent' }],
    });

    expect(result.status).toBe('FAILED');
    expect(result.nodeResults.agent.error).toBe('The model refused the request');
    expect(result.errorMessage).toBe('The model refused the request');
  });

  it('keeps a plain error message unchanged', async () => {
    mockActivities.executeHttpActivity.mockRejectedValue(
      Object.assign(new Error('outer'), { cause: new Error('inner') }),
    );

    const result = await dynamicDagWorkflow({
      executionId: 'exec-plain',
      workflowId: 'wf-1',
      tenantId: 'tenant-1',
      triggerPayload: {},
      nodes: [
        { id: 'trig', type: 'manualTrigger', position: { x: 0, y: 0 }, data: { label: 'Go', config: {} } },
        { id: 'http', type: 'httpRequestNode', position: { x: 0, y: 0 }, data: { label: 'Call', config: { url: 'https://x.test' } } },
      ],
      edges: [{ id: 'e1', source: 'trig', target: 'http' }],
    });

    expect(result.errorMessage).toBe('outer');
  });

  describe('run history', () => {
    const DAY_MS = 86_400_000;
    const trigger = {
      id: 'trigger',
      type: 'manualTrigger' as const,
      position: { x: 0, y: 0 },
      data: { label: 'Start', config: {} },
    };

    const recordsFor = (nodeId: string) =>
      mockActivities.recordNodeResultActivity.mock.calls
        .map(([params]) => params)
        .filter((params) => params.nodeId === nodeId);

    it('records COMPLETED once when a two-step run finishes', async () => {
      mockActivities.executeHttpActivity.mockResolvedValue({ status: 200 });

      const result = await dynamicDagWorkflow({
        executionId: 'exec-done',
        workflowId: 'wf-1',
        tenantId: 'tenant-1',
        triggerPayload: {},
        nodes: [
          trigger,
          { id: 'http', type: 'httpRequestNode', position: { x: 0, y: 0 }, data: { label: 'Call', config: { url: 'https://x.test' } } },
        ],
        edges: [{ id: 'e1', source: 'trigger', target: 'http' }],
      });

      expect(mockActivities.recordRunFinishedActivity).toHaveBeenCalledTimes(1);
      expect(mockActivities.recordRunFinishedActivity).toHaveBeenCalledWith({
        executionId: 'exec-done',
        tenantId: 'tenant-1',
        status: 'COMPLETED',
        errorMessage: null,
        finishedAt: result.finishedAt,
      });
    });

    it("records FAILED with the step's message when a step fails", async () => {
      mockActivities.executeHttpActivity.mockRejectedValue(
        new Error('500 Internal Server Error'),
      );

      await dynamicDagWorkflow({
        executionId: 'exec-failed',
        workflowId: 'wf-1',
        tenantId: 'tenant-1',
        triggerPayload: {},
        nodes: [
          trigger,
          { id: 'http', type: 'httpRequestNode', position: { x: 0, y: 0 }, data: { label: 'Call', config: { url: 'https://x.test' } } },
        ],
        edges: [{ id: 'e1', source: 'trigger', target: 'http' }],
      });

      expect(mockActivities.recordRunFinishedActivity).toHaveBeenCalledTimes(1);
      expect(mockActivities.recordRunFinishedActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          executionId: 'exec-failed',
          tenantId: 'tenant-1',
          status: 'FAILED',
          errorMessage: '500 Internal Server Error',
        }),
      );
    });

    it('records CANCELLED and rethrows when the run is cancelled', async () => {
      const cancelled = new CancelledFailure('Workflow cancelled');
      mockActivities.executeHttpActivity.mockRejectedValue(cancelled);
      // In a cancelled scope the step's FAILED record cannot be scheduled either.
      mockActivities.recordNodeResultActivity.mockImplementation(
        async (params: any) => {
          if (params.status === 'FAILED') throw cancelled;
          return { recorded: true };
        },
      );

      try {
        await expect(
          dynamicDagWorkflow({
            executionId: 'exec-cancelled',
            workflowId: 'wf-1',
            tenantId: 'tenant-1',
            triggerPayload: {},
            nodes: [
              trigger,
              { id: 'http', type: 'httpRequestNode', position: { x: 0, y: 0 }, data: { label: 'Call', config: { url: 'https://x.test' } } },
            ],
            edges: [{ id: 'e1', source: 'trigger', target: 'http' }],
          }),
        ).rejects.toBe(cancelled);
      } finally {
        mockActivities.recordNodeResultActivity.mockReset();
        mockActivities.recordNodeResultActivity.mockResolvedValue({ recorded: true });
      }

      expect(mockActivities.recordRunFinishedActivity).toHaveBeenCalledTimes(1);
      expect(mockActivities.recordRunFinishedActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          executionId: 'exec-cancelled',
          status: 'CANCELLED',
          errorMessage: null,
        }),
      );
    });

    it('rethrows the original error when recording the finish fails too', async () => {
      const cancelled = new CancelledFailure('Workflow cancelled');
      mockActivities.executeHttpActivity.mockRejectedValue(cancelled);
      mockActivities.recordNodeResultActivity.mockImplementation(
        async (params: any) => {
          if (params.status === 'FAILED') throw cancelled;
          return { recorded: true };
        },
      );
      mockActivities.recordRunFinishedActivity.mockRejectedValueOnce(
        new Error('database unavailable'),
      );

      try {
        await expect(
          dynamicDagWorkflow({
            executionId: 'exec-cancelled',
            workflowId: 'wf-1',
            tenantId: 'tenant-1',
            triggerPayload: {},
            nodes: [
              trigger,
              { id: 'http', type: 'httpRequestNode', position: { x: 0, y: 0 }, data: { label: 'Call', config: { url: 'https://x.test' } } },
            ],
            edges: [{ id: 'e1', source: 'trigger', target: 'http' }],
          }),
        ).rejects.toBe(cancelled);
      } finally {
        mockActivities.recordNodeResultActivity.mockReset();
        mockActivities.recordNodeResultActivity.mockResolvedValue({ recorded: true });
      }

      expect(mockActivities.recordRunFinishedActivity).toHaveBeenCalledTimes(1);
      expect(mockLog.warn).toHaveBeenCalledWith(
        expect.stringContaining('database unavailable'),
        expect.objectContaining({ executionId: 'exec-cancelled' }),
      );
    });

    it("labels every step record with the step's label", async () => {
      mockActivities.executeHttpActivity.mockRejectedValue(new Error('boom'));
      mockActivities.executeEmailActivity.mockResolvedValue({ success: true });

      await dynamicDagWorkflow({
        executionId: 'exec-labels',
        workflowId: 'wf-1',
        tenantId: 'tenant-1',
        triggerPayload: {},
        nodes: [
          trigger,
          { id: 'http', type: 'httpRequestNode', position: { x: 0, y: 0 }, data: { label: 'Call', config: { url: 'https://x.test' }, continueOnFail: true } },
          { id: 'email', type: 'sendEmailNode', position: { x: 0, y: 0 }, data: { label: 'Notify', config: { to: 'a@b.co' } } },
        ],
        edges: [
          { id: 'e1', source: 'trigger', target: 'http' },
          { id: 'e2', source: 'trigger', target: 'email' },
        ],
      });

      const labels = mockActivities.recordNodeResultActivity.mock.calls.map(
        ([params]) => [params.nodeId, params.status, params.label],
      );
      expect(labels).toEqual([
        ['trigger', 'SUCCESS', 'Start'],
        ['http', 'FAILED', 'Call'],
        ['email', 'SUCCESS', 'Notify'],
      ]);
    });

    it("records an approval step's wait as a step approval with its message and a 3-day expiry", async () => {
      const { condition } = require('@temporalio/workflow');
      (condition as jest.Mock).mockResolvedValueOnce(false);

      await dynamicDagWorkflow({
        executionId: 'exec-approval',
        workflowId: 'wf-approval',
        tenantId: 'tenant-1',
        triggerPayload: { payload: { name: 'Acme Ltd' } },
        nodes: [
          trigger,
          {
            id: 'approval-node',
            type: 'approvalNode',
            position: { x: 0, y: 0 },
            data: {
              label: 'Manager sign-off',
              config: { message: 'Approve the deal for {{ $trigger.payload.name }}' },
            },
          },
        ],
        edges: [{ id: 'e1', source: 'trigger', target: 'approval-node' }],
      });

      const [waiting] = recordsFor('approval-node').filter(
        (params) => params.status === 'WAITING',
      );
      expect(waiting).toEqual(
        expect.objectContaining({
          workflowId: 'wf-approval',
          tenantId: 'tenant-1',
          label: 'Manager sign-off',
          approval: {
            id: 'approval-uuid',
            kind: 'step',
            title: 'Manager sign-off',
            details: { message: 'Approve the deal for Acme Ltd' },
            requestedAt: expect.any(String),
            expiresAt: expect.any(String),
          },
        }),
      );
      expect(
        Date.parse(waiting.approval.expiresAt) -
          Date.parse(waiting.approval.requestedAt),
      ).toBe(3 * DAY_MS);
    });

    it('records a step approval without a message as a null message', async () => {
      const { condition } = require('@temporalio/workflow');
      (condition as jest.Mock).mockResolvedValueOnce(false);

      await dynamicDagWorkflow({
        executionId: 'exec-approval-plain',
        workflowId: 'wf-approval',
        tenantId: 'tenant-1',
        triggerPayload: {},
        nodes: [
          trigger,
          {
            id: 'approval-node',
            type: 'approvalNode',
            position: { x: 0, y: 0 },
            data: { label: '', config: {}, timeoutDuration: '1 day' },
          },
        ],
        edges: [{ id: 'e1', source: 'trigger', target: 'approval-node' }],
      });

      const [waiting] = recordsFor('approval-node').filter(
        (params) => params.status === 'WAITING',
      );
      expect(waiting.approval).toEqual(
        expect.objectContaining({ title: 'Approval', details: { message: null } }),
      );
      expect(
        Date.parse(waiting.approval.expiresAt) -
          Date.parse(waiting.approval.requestedAt),
      ).toBe(DAY_MS);
    });

    it("records an agent's approval request as an agent action with the tool and preview", async () => {
      const tool = { id: 'call-1', name: 'payoutBatch', args: { amount: 10000 } };
      const preview = { summary: 'Prepared batch payout of $10,000.' };
      mockExecuteChild.mockImplementationOnce(async () => {
        await mockHandlers.get(agentApprovalRequestedSignal)!({
          nodeId: 'agent',
          tool,
          preview,
        });
        return { status: 'COMPLETED', finalResponse: 'done', stepsExecuted: 1 };
      });

      await dynamicDagWorkflow({
        executionId: 'exec-agent',
        workflowId: 'wf-agent',
        tenantId: 'tenant-1',
        triggerPayload: {},
        nodes: [
          trigger,
          {
            id: 'agent',
            type: 'aiAgentNode',
            position: { x: 0, y: 0 },
            data: { label: 'Finance Agent', config: { goal: 'Pay out', timeoutDuration: '2 days' } },
          },
        ],
        edges: [{ id: 'e1', source: 'trigger', target: 'agent' }],
      });

      const [waiting] = recordsFor('agent').filter(
        (params) => params.status === 'WAITING',
      );
      expect(waiting).toEqual(
        expect.objectContaining({
          workflowId: 'wf-agent',
          tenantId: 'tenant-1',
          label: 'Finance Agent',
          approval: {
            id: 'approval-uuid',
            kind: 'agent_action',
            title: 'Finance Agent',
            details: { tool, preview },
            requestedAt: expect.any(String),
            expiresAt: expect.any(String),
          },
        }),
      );
      expect(
        Date.parse(waiting.approval.expiresAt) -
          Date.parse(waiting.approval.requestedAt),
      ).toBe(2 * DAY_MS);
    });

    it("titles an unlabelled agent's approval request 'AI Agent'", async () => {
      mockExecuteChild.mockImplementationOnce(async () => {
        await mockHandlers.get(agentApprovalRequestedSignal)!({
          nodeId: 'agent',
          tool: { id: 'call-1', name: 'sendEmail', args: {} },
          preview: {},
        });
        return { status: 'COMPLETED', finalResponse: 'done', stepsExecuted: 1 };
      });

      await dynamicDagWorkflow({
        executionId: 'exec-agent',
        workflowId: 'wf-agent',
        tenantId: 'tenant-1',
        triggerPayload: {},
        nodes: [
          trigger,
          {
            id: 'agent',
            type: 'aiAgentNode',
            position: { x: 0, y: 0 },
            data: { label: '', config: { goal: 'Email' } },
          },
        ],
        edges: [{ id: 'e1', source: 'trigger', target: 'agent' }],
      });

      const [waiting] = recordsFor('agent').filter(
        (params) => params.status === 'WAITING',
      );
      expect(waiting.approval.title).toBe('AI Agent');
    });

    it('records who rejected an approval step in its output', async () => {
      const { condition } = require('@temporalio/workflow');
      (condition as jest.Mock).mockImplementationOnce(async (predicate) => {
        mockHandlers.get(rejectNodeSignal)!({
          nodeId: 'approval-node',
          rejectedBy: 'user-42',
          reason: 'Too expensive',
        });
        return predicate();
      });

      await dynamicDagWorkflow({
        executionId: 'exec-reject',
        workflowId: 'wf-1',
        tenantId: 'tenant-1',
        triggerPayload: {},
        nodes: [
          trigger,
          { id: 'approval-node', type: 'approvalNode', position: { x: 0, y: 0 }, data: { label: 'Sign-off', config: {} } },
        ],
        edges: [{ id: 'e1', source: 'trigger', target: 'approval-node' }],
      });

      const [done] = recordsFor('approval-node').filter(
        (params) => params.status === 'SUCCESS',
      );
      expect(done.output).toEqual({
        decision: 'REJECTED',
        rejectedBy: 'user-42',
        reason: 'Too expensive',
      });
    });
  });
});
