import {
  AiProvider,
  AiIncompleteAnswerError,
  AiProviderError,
  AiGenerateOptions,
  AiGenerateResult,
  AiStructuredOptions,
  AiStructuredResult,
  AiToolOptions,
  AiToolResult,
  AiMessage,
  AiContentBlock,
  AiTextContent,
  AiToolUseContent,
  AiToolResultContent,
  AiUsage,
} from '../interfaces/ai-provider.interface';
import { fromProviderToolName, toProviderToolName } from './tool-names';
import { capabilitiesFor } from './model-catalog';
import { toStructuredOutputSchema } from './structured-output-schema';

/**
 * Ways to get JSON that matches a schema. Models differ in which they take:
 * Claude 5.5 and later reject a forced tool call, some open models have no
 * structured outputs, and a few take tools only when the model may choose.
 */
export type StructuredStrategy = 'json_schema' | 'forced_tool' | 'auto_tool';

/** The way that last worked for each model, so a refusal is paid for once, not every call. */
const workingStrategy = new Map<string, StructuredStrategy>();

/** Exported for tests. */
export function resetStructuredStrategies(): void {
  workingStrategy.clear();
}

/** Kept low: OpenRouter proxies models whose output cap is far below OpenAI's. */
const DEFAULT_MAX_TOKENS = 4096;

/** Worth another attempt: the request was fine, the service was not. */
const RETRYABLE_STATUSES = new Set([408, 409, 429]);

interface OpenAiToolCall {
  id?: string;
  type?: 'function';
  function: { name: string; arguments: string };
}

interface OpenAiAssistantMessage {
  role?: 'assistant';
  content?: string | null;
  tool_calls?: OpenAiToolCall[];
  /** OpenRouter's reasoning blocks; sent back so the model keeps its own reasoning. */
  reasoning_details?: unknown;
}

interface OpenAiChatCompletionResponse {
  model?: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
    /** OpenRouter: what the call cost, in USD credits. */
    cost?: number;
  };
  choices?: Array<{
    finish_reason?: string;
    message?: OpenAiAssistantMessage;
  }>;
}

/**
 * Implements the OpenAI-compatible Chat Completions API — used for both OpenAI
 * itself and OpenRouter (which mirrors OpenAI's request/response shape and lets
 * `model` be any of the open/third-party models it proxies).
 *
 * Prompt caching is automatic on OpenAI for long prompts, so `cache` needs no
 * request field here; cached tokens are read back from the usage block.
 */
export class OpenAiCompatibleProvider implements AiProvider {
  readonly name: string;
  readonly defaultMaxTokens = DEFAULT_MAX_TOKENS;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly defaultModel: string;

  constructor(opts: {
    name: string;
    apiKey: string;
    baseUrl: string;
    defaultModel: string;
  }) {
    this.name = opts.name;
    this.apiKey = opts.apiKey;
    this.baseUrl = opts.baseUrl;
    this.defaultModel = opts.defaultModel;
  }

  async generateText(options: AiGenerateOptions): Promise<AiGenerateResult> {
    const json = await this.request<OpenAiChatCompletionResponse>(
      this.baseBody(options),
    );

    const choice = json.choices?.[0];
    this.assertNotErrored(choice?.finish_reason);
    return {
      text: choice?.message?.content ?? '',
      usage: this.usageOf(json),
      model: json.model ?? this.defaultModel,
      stopReason: choice?.finish_reason ?? null,
    };
  }

  /**
   * OpenAI direct gets a forced function call, which every OpenAI model
   * takes. OpenRouter models differ, so the ways are tried in turn — the
   * model's own parameter list decides the order when it is known — and the
   * one that works is remembered for that model.
   */
  async generateStructured<T>(
    options: AiStructuredOptions,
  ): Promise<AiStructuredResult<T>> {
    const model = options.model || this.defaultModel;
    const strategies = this.structuredStrategies(model);
    let lastError: unknown;
    for (const strategy of strategies) {
      try {
        const result = await this.structuredWith<T>(strategy, options);
        if (strategies.length > 1) workingStrategy.set(model, strategy);
        return result;
      } catch (err) {
        lastError = err;
        // Only a request the model rejected outright is worth another way;
        // an outage or a refusal would fail the same way again.
        if (!(err instanceof AiProviderError) || err.status !== 400) throw err;
        if (workingStrategy.get(model) === strategy) workingStrategy.delete(model);
      }
    }
    throw lastError;
  }

  private structuredStrategies(model: string): StructuredStrategy[] {
    if (this.name !== 'openrouter') return ['forced_tool'];
    const remembered = workingStrategy.get(model);
    const capabilities = capabilitiesFor(model);
    const params = capabilities?.supportedParameters;
    let order: StructuredStrategy[];
    if (!params) {
      order = ['json_schema', 'forced_tool', 'auto_tool'];
    } else {
      order = [];
      if (params.has('structured_outputs') || params.has('response_format')) order.push('json_schema');
      if (params.has('tool_choice')) order.push('forced_tool');
      if (params.has('tools')) order.push('auto_tool');
      if (!order.length) order.push('json_schema');
    }
    return remembered ? [remembered, ...order.filter((s) => s !== remembered)] : order;
  }

  private async structuredWith<T>(
    strategy: StructuredStrategy,
    options: AiStructuredOptions,
  ): Promise<AiStructuredResult<T>> {
    const base = this.baseBody(options);
    let body: Record<string, unknown>;
    if (strategy === 'json_schema') {
      body = {
        ...base,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: options.schemaName,
            strict: true,
            schema: toStructuredOutputSchema(options.jsonSchema),
          },
        },
        // Only endpoints that honour the schema; others would answer freely.
        provider: { ...(base.provider as object), require_parameters: true },
      };
    } else {
      const tool = {
        type: 'function',
        function: { name: options.schemaName, parameters: options.jsonSchema },
      };
      body =
        strategy === 'forced_tool'
          ? {
              ...base,
              tools: [tool],
              tool_choice: { type: 'function', function: { name: options.schemaName } },
            }
          : {
              ...base,
              messages: this.buildMessages({
                ...options,
                system: [
                  options.system,
                  `Answer only by calling the ${options.schemaName} tool once.`,
                ]
                  .filter(Boolean)
                  .join('\n\n'),
              }),
              tools: [tool],
            };
    }

    const json = await this.request<OpenAiChatCompletionResponse>(body);
    const choice = json.choices?.[0];
    this.assertComplete(choice?.finish_reason);

    const toolCall = choice?.message?.tool_calls?.[0];
    let data: unknown;
    if (toolCall) {
      data = this.parseArguments(toolCall);
    } else if (strategy !== 'forced_tool' && choice?.message?.content) {
      data = this.parseJsonText(choice.message.content);
    } else {
      throw new AiProviderError(
        'AI response did not include the expected structured output',
      );
    }

    return {
      data: data as T,
      usage: this.usageOf(json),
      model: json.model ?? options.model ?? this.defaultModel,
    };
  }

  /** JSON written as the reply, allowing for a fenced code block around it. */
  private parseJsonText(text: string): Record<string, unknown> {
    const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    try {
      return JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      throw new AiIncompleteAnswerError(
        'AI response structured output was not valid JSON',
      );
    }
  }

  /**
   * What every request carries. On OpenRouter: the cost in the reply, backup
   * models, the effort where the model takes one, and prompt caching for
   * Claude models, which cache only when asked.
   */
  private baseBody(options: AiGenerateOptions): Record<string, unknown> {
    const model = options.model || this.defaultModel;
    const body: Record<string, unknown> = {
      model,
      max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      messages: this.buildMessages(options),
    };
    if (this.name !== 'openrouter') return body;

    body.usage = { include: true };
    const fallbacks = (options.fallbackModels ?? []).filter((m) => m && m !== model);
    if (fallbacks.length) body.models = [model, ...fallbacks];
    const capabilities = capabilitiesFor(model);
    const params = capabilities?.supportedParameters;
    if (options.effort && (params?.has('reasoning') || params?.has('reasoning_effort'))) {
      body.reasoning =
        options.effort !== 'none'
          ? { effort: options.effort }
          : capabilities?.thinkingOptional
            ? { enabled: false }
            : { effort: 'low' };
    }
    if (options.cache && /^~?anthropic\//.test(model)) {
      body.cache_control = { type: 'ephemeral' };
    }
    return body;
  }

  async generateWithTools(options: AiToolOptions): Promise<AiToolResult> {
    const json = await this.request<OpenAiChatCompletionResponse>({
      ...this.baseBody(options),
      ...(options.tools.length
        ? {
            tools: options.tools.map((tool) => ({
              type: 'function',
              function: {
                name: toProviderToolName(tool.name),
                description: tool.description,
                parameters: tool.inputSchema,
              },
            })),
          }
        : {}),
    });

    const choice = json.choices?.[0];
    this.assertNotErrored(choice?.finish_reason);
    if (choice?.finish_reason === 'length') {
      // A tool call's arguments may be half-written; never act on them.
      throw new AiProviderError('AI response was cut off before it was complete', false);
    }
    const message = choice?.message ?? {};
    return {
      text: message.content ?? '',
      toolCalls: (message.tool_calls ?? []).map((call) => ({
        id: call.id ?? '',
        name: fromProviderToolName(call.function.name),
        input: this.parseArguments(call),
      })),
      raw: { provider: this.name, content: this.replayableTurn(message) },
      usage: this.usageOf(json),
      model: json.model ?? this.defaultModel,
      stopReason:
        choice?.finish_reason === 'content_filter'
          ? 'refusal'
          : (choice?.finish_reason ?? null),
    };
  }

  /**
   * Only the request-side fields of the assistant message. A response also
   * carries `refusal`, `annotations`, `audio` and provider extras, which
   * strict endpoints reject when they come back inside `messages`.
   */
  private replayableTurn(message: OpenAiAssistantMessage): OpenAiAssistantMessage {
    return {
      role: 'assistant',
      content: message.content ?? null,
      ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
      ...(message.reasoning_details !== undefined
        ? { reasoning_details: message.reasoning_details }
        : {}),
    };
  }

  /** OpenRouter reports an upstream failure as a finish reason, not a status. */
  private assertNotErrored(finishReason: string | undefined): void {
    if (finishReason === 'error') {
      throw new AiProviderError(`${this.name} reported an error from the model's host`);
    }
  }

  private assertComplete(finishReason: string | undefined): void {
    this.assertNotErrored(finishReason);
    if (finishReason === 'length') {
      throw new AiIncompleteAnswerError(
        'AI response was cut off before the structured output was complete',
      );
    }
    if (finishReason === 'content_filter') {
      throw new AiProviderError('The AI provider declined to answer this request', false);
    }
  }

  private parseArguments(call: OpenAiToolCall): Record<string, unknown> {
    try {
      return JSON.parse(call.function.arguments || '{}') as Record<string, unknown>;
    } catch {
      throw new AiIncompleteAnswerError(
        'AI response tool arguments were not valid JSON',
      );
    }
  }

  /** `prompt_tokens` includes cached tokens; split them out to match AiUsage. */
  private usageOf(json: OpenAiChatCompletionResponse): AiUsage {
    const cached = json.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    const written = json.usage?.prompt_tokens_details?.cache_write_tokens ?? 0;
    const cost = json.usage?.cost;
    return {
      inputTokens: Math.max(0, (json.usage?.prompt_tokens ?? 0) - cached - written),
      outputTokens: json.usage?.completion_tokens ?? 0,
      cacheReadInputTokens: cached,
      cacheCreationInputTokens: written,
      ...(typeof cost === 'number' && Number.isFinite(cost) ? { costUsd: cost } : {}),
    };
  }

  private buildMessages(options: AiGenerateOptions): unknown[] {
    const messages: unknown[] = [];
    if (options.system) {
      messages.push({ role: 'system', content: options.system });
    }
    for (const message of options.messages) {
      messages.push(...this.mapMessage(message));
    }
    return messages;
  }

  /** One AiMessage can become several: each tool result is its own `tool` message. */
  private mapMessage(message: AiMessage): unknown[] {
    if (message.raw?.provider === this.name) return [message.raw.content];
    if (typeof message.content === 'string') {
      return [{ role: message.role, content: message.content }];
    }

    const toolUses = message.content.filter(
      (b): b is AiToolUseContent => b.type === 'tool_use',
    );
    const toolResults = message.content.filter(
      (b): b is AiToolResultContent => b.type === 'tool_result',
    );
    const other = message.content.filter(
      (b) => b.type !== 'tool_use' && b.type !== 'tool_result',
    );

    if (message.role === 'assistant' && toolUses.length) {
      const text = other
        .filter((b): b is AiTextContent => b.type === 'text')
        .map((b) => b.text)
        .join('');
      return [
        {
          role: 'assistant',
          content: text || null,
          tool_calls: toolUses.map((b) => ({
            id: b.id,
            type: 'function',
            function: {
              name: toProviderToolName(b.name),
              arguments: JSON.stringify(b.input),
            },
          })),
        },
      ];
    }

    const mapped: unknown[] = toolResults.map((b) => ({
      role: 'tool',
      tool_call_id: b.toolUseId,
      content: b.content,
    }));
    if (other.length) {
      mapped.push({
        role: message.role,
        content: other.map((block) => this.mapContentBlock(block)),
      });
    }
    return mapped;
  }

  private mapContentBlock(block: AiContentBlock): unknown {
    if (block.type === 'text') {
      return { type: 'text', text: block.text };
    }
    if (block.type === 'image') {
      const url =
        block.url ?? `data:${block.mimeType};base64,${block.data ?? ''}`;
      return { type: 'image_url', image_url: { url } };
    }
    if (block.type === 'document') {
      // The chat-completions file part. OpenAI and OpenRouter read PDFs this
      // way; a server that does not will reject the request, not misread it.
      return {
        type: 'file',
        file: {
          filename: block.filename ?? 'document.pdf',
          file_data: `data:${block.mimeType};base64,${block.data}`,
        },
      };
    }
    throw new AiProviderError(`Unexpected ${block.type} block in a ${this.name} message`);
  }

  private async request<T>(body: Record<string, unknown>): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
    };
    if (this.name === 'openrouter') {
      headers['X-Title'] = 'Kerf';
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new AiProviderError(`Failed to call ${this.name}: ${message}`);
    }

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      throw new AiProviderError(
        `${this.name} API error (${response.status}): ${errorBody || response.statusText}`,
        response.status >= 500 || RETRYABLE_STATUSES.has(response.status),
        response.status,
      );
    }

    return (await response.json()) as T;
  }
}
