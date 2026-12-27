import {
  OpenAiCompatibleProvider,
  resetStructuredStrategies,
} from './openai-compatible.provider';
import {
  anthropicSupportsEffort,
  capabilitiesFor,
  pricingFor,
  refreshOpenRouterCatalog,
  setOpenRouterCatalog,
} from './model-catalog';
import { AiProviderError } from '../interfaces/ai-provider.interface';
import { estimateCostUsd } from '../ai.service';

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status < 400,
    status,
    statusText: status < 400 ? 'OK' : 'Error',
    json: jest.fn().mockResolvedValue(body),
    text: jest.fn().mockResolvedValue(JSON.stringify(body)),
  } as unknown as Response;
}

const reply = (
  message: Record<string, unknown>,
  usage: Record<string, unknown> = {},
) =>
  jsonResponse({
    choices: [{ message, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 20, ...usage },
    model: 'x',
  });

describe('OpenRouter support', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as never;
    resetStructuredStrategies();
    setOpenRouterCatalog([], 0);
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const provider = () =>
    new OpenAiCompatibleProvider({
      name: 'openrouter',
      apiKey: 'k',
      baseUrl: 'https://openrouter.ai/api/v1',
      defaultModel: 'anthropic/claude-opus-5.6',
    });

  const structured = {
    messages: [{ role: 'user' as const, content: 'read this' }],
    jsonSchema: {
      type: 'object',
      properties: { qty: { type: 'integer', minimum: 1 } },
      required: ['qty'],
    },
    schemaName: 'read_rfq',
  };

  describe('model catalog', () => {
    it('reads prices per token into prices per million, with the discount applied', () => {
      setOpenRouterCatalog([
        {
          id: 'qwen/qwen3-max',
          pricing: {
            prompt: '0.000001',
            completion: '0.000004',
            input_cache_read: '0.0000002',
            discount: 0.5,
          },
          supported_parameters: ['tools', 'structured_outputs', 'reasoning'],
          architecture: { input_modalities: ['text', 'image'] },
        },
      ]);
      const price = pricingFor('qwen/qwen3-max')!;
      expect(price.input).toBeCloseTo(0.5);
      expect(price.output).toBeCloseTo(2);
      expect(price.cacheRead).toBeCloseTo(0.1);
      expect(
        capabilitiesFor('qwen/qwen3-max')?.supportedParameters.has('reasoning'),
      ).toBe(true);
    });

    it('prices current Claude models, including their OpenRouter slugs', () => {
      expect(pricingFor('claude-opus-5-6')).toMatchObject({
        input: 4,
        output: 20,
      });
      expect(pricingFor('anthropic/claude-sonnet-5.6')).toMatchObject({
        input: 2,
        output: 10,
        cacheRead: 0.1,
      });
      expect(pricingFor('claude-fable-5-2')).toMatchObject({
        input: 8,
        output: 40,
      });
      expect(pricingFor('someone/unknown-model')).toBeNull();
    });

    it('sends effort only to Claude models that take it', () => {
      expect(anthropicSupportsEffort('claude-opus-5-6')).toBe(true);
      expect(anthropicSupportsEffort('claude-haiku-5-5')).toBe(true);
      expect(anthropicSupportsEffort('claude-haiku-4-5')).toBe(false);
      expect(anthropicSupportsEffort('claude-sonnet-4-5')).toBe(false);
    });

    it('keeps the old list when the refresh fails, and never throws', async () => {
      setOpenRouterCatalog(
        [
          {
            id: 'a/b',
            pricing: { prompt: '0.000001', completion: '0.000002' },
          },
        ],
        0,
      );
      const failing = jest.fn().mockRejectedValue(new Error('offline'));
      await expect(
        refreshOpenRouterCatalog(failing as never, 7 * 3600_000),
      ).resolves.toBeUndefined();
      expect(pricingFor('a/b')).toEqual({ input: 1, output: 2 });
    });

    it('uses the cost OpenRouter reports over any table', () => {
      expect(
        estimateCostUsd('claude-opus-5-6', {
          inputTokens: 1_000_000,
          outputTokens: 0,
          costUsd: 0.42,
        }),
      ).toBe(0.42);
      expect(
        estimateCostUsd('claude-opus-5-6', {
          inputTokens: 1_000_000,
          outputTokens: 0,
        }),
      ).toBe(4);
    });
  });

  describe('requests', () => {
    it('asks for the cost, sends backup models, effort and Claude caching', async () => {
      setOpenRouterCatalog([
        {
          id: 'anthropic/claude-opus-5.6',
          supported_parameters: ['reasoning', 'tools'],
        },
      ]);
      fetchMock.mockResolvedValue(reply({ content: 'hi' }, { cost: 0.0123 }));
      const result = await provider().generateText({
        messages: [{ role: 'user', content: 'hi' }],
        effort: 'low',
        cache: true,
        fallbackModels: ['google/gemini-3-pro', 'anthropic/claude-opus-5.6'],
      });
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.usage).toEqual({ include: true });
      expect(body.models).toEqual([
        'anthropic/claude-opus-5.6',
        'google/gemini-3-pro',
      ]);
      expect(body.reasoning).toEqual({ effort: 'low' });
      expect(body.cache_control).toEqual({ type: 'ephemeral' });
      expect(result.usage.costUsd).toBe(0.0123);
    });

    it('turns thinking off only where the model allows it', async () => {
      const model = (id: string, mandatory: boolean) => ({
        id,
        supported_parameters: [
          'reasoning',
          'response_format',
          'structured_outputs',
        ],
        reasoning: { mandatory },
      });
      setOpenRouterCatalog([model('a/free', false), model('a/must', true)]);
      const sent = async (id: string) => {
        fetchMock.mockResolvedValue(reply({ content: '{"qty":1}' }));
        await provider().generateStructured({
          ...structured,
          model: id,
          effort: 'none',
        });
        return JSON.parse(fetchMock.mock.lastCall[1].body).reasoning;
      };
      expect(await sent('a/free')).toEqual({ enabled: false });
      expect(await sent('a/must')).toEqual({ effort: 'low' });
    });

    it('leaves effort out for a model that does not list it', async () => {
      fetchMock.mockResolvedValue(reply({ content: 'hi' }));
      await provider().generateText({
        model: 'meta-llama/llama-4',
        messages: [{ role: 'user', content: 'hi' }],
        effort: 'low',
        cache: true,
      });
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.reasoning).toBeUndefined();
      expect(body.cache_control).toBeUndefined();
    });

    it('counts cache writes apart from ordinary input', async () => {
      fetchMock.mockResolvedValue(
        reply(
          { content: 'hi' },
          {
            prompt_tokens: 100,
            prompt_tokens_details: {
              cached_tokens: 30,
              cache_write_tokens: 50,
            },
          },
        ),
      );
      const result = await provider().generateText({
        messages: [{ role: 'user', content: 'hi' }],
      });
      expect(result.usage).toMatchObject({
        inputTokens: 20,
        cacheReadInputTokens: 30,
        cacheCreationInputTokens: 50,
      });
    });

    it('treats an upstream error finish as a retryable failure', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          choices: [{ message: { content: '' }, finish_reason: 'error' }],
          usage: {},
        }),
      );
      await expect(
        provider().generateText({
          messages: [{ role: 'user', content: 'hi' }],
        }),
      ).rejects.toMatchObject({ retryable: true });
    });
  });

  describe('structured output', () => {
    it('uses structured outputs first, on endpoints that honour them', async () => {
      fetchMock.mockResolvedValue(
        reply({ content: '```json\n{"qty": 500}\n```' }),
      );
      const result = await provider().generateStructured(structured);
      expect(result.data).toEqual({ qty: 500 });
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.response_format.type).toBe('json_schema');
      expect(
        body.response_format.json_schema.schema.properties.qty.minimum,
      ).toBeUndefined();
      expect(body.response_format.json_schema.schema.additionalProperties).toBe(
        false,
      );
      expect(body.provider).toEqual({ require_parameters: true });
      expect(body.tool_choice).toBeUndefined();
    });

    it('falls back to a forced tool call when the model rejects structured outputs, and remembers it', async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({ error: 'no structured outputs' }, 400),
        )
        .mockResolvedValueOnce(
          reply({
            tool_calls: [
              { function: { name: 'read_rfq', arguments: '{"qty":2}' } },
            ],
          }),
        )
        .mockResolvedValueOnce(
          reply({
            tool_calls: [
              { function: { name: 'read_rfq', arguments: '{"qty":3}' } },
            ],
          }),
        );
      const p = provider();
      expect((await p.generateStructured(structured)).data).toEqual({ qty: 2 });
      expect((await p.generateStructured(structured)).data).toEqual({ qty: 3 });
      // Second call went straight to the way that worked.
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(
        JSON.parse(fetchMock.mock.calls[2][1].body).tool_choice,
      ).toBeDefined();
    });

    it('lets the model choose the tool when forcing one is refused (Claude 5.5 and later)', async () => {
      setOpenRouterCatalog([
        {
          id: 'anthropic/claude-opus-5.6',
          supported_parameters: ['tools', 'tool_choice'],
        },
      ]);
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse(
            {
              error:
                'tool_choice: type "tool" and "any" are not supported for this model.',
            },
            400,
          ),
        )
        .mockResolvedValueOnce(
          reply({
            tool_calls: [
              { function: { name: 'read_rfq', arguments: '{"qty":9}' } },
            ],
          }),
        );
      const result = await provider().generateStructured(structured);
      expect(result.data).toEqual({ qty: 9 });
      const second = JSON.parse(fetchMock.mock.calls[1][1].body);
      expect(second.tool_choice).toBeUndefined();
      expect(second.messages[0].content).toContain('read_rfq');
    });

    it('does not try other ways after an outage', async () => {
      fetchMock.mockResolvedValue(jsonResponse({ error: 'down' }, 503));
      const err = await provider()
        .generateStructured(structured)
        .catch((e) => e);
      expect(err).toBeInstanceOf(AiProviderError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('keeps a forced tool call for OpenAI itself', async () => {
      const openai = new OpenAiCompatibleProvider({
        name: 'openai',
        apiKey: 'k',
        baseUrl: 'https://api.openai.com/v1',
        defaultModel: 'gpt-4o',
      });
      fetchMock.mockResolvedValue(
        reply({
          tool_calls: [
            { function: { name: 'read_rfq', arguments: '{"qty":1}' } },
          ],
        }),
      );
      await openai.generateStructured(structured);
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.tool_choice).toBeDefined();
      expect(body.usage).toBeUndefined();
    });
  });
});
