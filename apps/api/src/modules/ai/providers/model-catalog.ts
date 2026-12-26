/**
 * What the app knows about a model: its price and, for OpenRouter models,
 * which request parameters it takes.
 *
 * Prices for direct Anthropic models are kept by hand below. OpenRouter
 * publishes a price and a parameter list for every model it serves, so those
 * are read from its public model list and kept for a few hours. That is what
 * lets an organisation switch to any OpenRouter model and still have its
 * budget and spend report count the right amount.
 */

export interface ModelPricing {
  /** USD per million input tokens. */
  input: number;
  /** USD per million output tokens. */
  output: number;
  /** USD per million cached input tokens read; absent means a tenth of `input`. */
  cacheRead?: number;
  /** USD per million tokens written to the cache; absent means 1.25 × `input`. */
  cacheWrite?: number;
}

export interface ModelCapabilities {
  /** Request parameters the model accepts, as OpenRouter lists them. */
  supportedParameters: ReadonlySet<string>;
  /** Input kinds: text, image, file, audio, video. */
  inputModalities: ReadonlySet<string>;
  maxCompletionTokens: number | null;
  /** The model thinks, and can be told not to. */
  thinkingOptional: boolean;
}

/**
 * Anthropic's published first-party rates, per million tokens (December
 * 2026). Update when they change; an unknown model falls back to
 * `DEFAULT_PRICING` and is logged, never refused.
 */
const ANTHROPIC_PRICING: Record<string, ModelPricing> = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
  'claude-fable-5-1': { input: 10, output: 50, cacheRead: 0.25 },
  'claude-fable-5': { input: 10, output: 50 },
  'claude-opus-5-6': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-opus-4-7': { input: 5, output: 25 },
  'claude-opus-4-6': { input: 5, output: 25 },
  'claude-sonnet-5-6': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-haiku-4-5': { input: 1, output: 5 },
};

/** Used when nothing is known about a model: a mid-range guess, on the high side. */
export const DEFAULT_PRICING: ModelPricing = { input: 3, output: 15 };

const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
/** How long OpenRouter's list is trusted before it is read again. */
const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
/** A slow model list must not hold up an AI call: the price falls back instead. */
const CATALOG_TIMEOUT_MS = 4000;

interface OpenRouterModel {
  id?: string;
  canonical_slug?: string;
  pricing?: Record<string, unknown>;
  architecture?: { input_modalities?: string[] };
  top_provider?: { max_completion_tokens?: number | null };
  supported_parameters?: string[];
  reasoning?: { mandatory?: boolean } | null;
}

interface CatalogEntry {
  pricing: ModelPricing | null;
  capabilities: ModelCapabilities;
}

let catalog = new Map<string, CatalogEntry>();
let loadedAt = 0;
let loading: Promise<void> | null = null;

/** USD per token as OpenRouter writes it ("0.000003"), as USD per million. */
function perMillion(value: unknown): number | undefined {
  const n =
    typeof value === 'string'
      ? Number(value)
      : typeof value === 'number'
        ? value
        : NaN;
  return Number.isFinite(n) && n >= 0 ? n * 1_000_000 : undefined;
}

export function parseOpenRouterModel(
  model: OpenRouterModel,
): CatalogEntry | null {
  if (!model.id) return null;
  const input = perMillion(model.pricing?.prompt);
  const output = perMillion(model.pricing?.completion);
  const discount = Number(model.pricing?.discount ?? 0);
  const factor =
    Number.isFinite(discount) && discount > 0 && discount <= 1
      ? 1 - discount
      : 1;
  const cacheRead = perMillion(model.pricing?.input_cache_read);
  const cacheWrite = perMillion(model.pricing?.input_cache_write);
  return {
    pricing:
      input === undefined || output === undefined
        ? null
        : {
            input: input * factor,
            output: output * factor,
            ...(cacheRead !== undefined
              ? { cacheRead: cacheRead * factor }
              : {}),
            ...(cacheWrite !== undefined
              ? { cacheWrite: cacheWrite * factor }
              : {}),
          },
    capabilities: {
      supportedParameters: new Set(model.supported_parameters ?? []),
      inputModalities: new Set(
        model.architecture?.input_modalities ?? ['text'],
      ),
      thinkingOptional: model.reasoning?.mandatory === false,
      maxCompletionTokens: model.top_provider?.max_completion_tokens ?? null,
    },
  };
}

/** Replaces the cached OpenRouter list; exported for tests. */
export function setOpenRouterCatalog(
  models: OpenRouterModel[],
  at = Date.now(),
): void {
  const next = new Map<string, CatalogEntry>();
  for (const model of models) {
    const entry = parseOpenRouterModel(model);
    if (!entry) continue;
    next.set(model.id!, entry);
    if (model.canonical_slug) next.set(model.canonical_slug, entry);
  }
  catalog = next;
  loadedAt = at;
}

/**
 * Reads OpenRouter's public model list when the copy held is missing or old.
 * Never throws: without the list, prices fall back to the table above and
 * requests use the parameters every model takes.
 */
export async function refreshOpenRouterCatalog(
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<void> {
  if (catalog.size > 0 && now - loadedAt < CATALOG_TTL_MS) return;
  loading ??= (async () => {
    try {
      const response = await fetchImpl(OPENROUTER_MODELS_URL, {
        signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
      });
      if (!response.ok) return;
      const body = (await response.json()) as { data?: OpenRouterModel[] };
      if (Array.isArray(body.data) && body.data.length) {
        setOpenRouterCatalog(body.data, now);
      }
    } catch {
      /* Keep whatever was held before; prices fall back. */
    } finally {
      loading = null;
    }
  })();
  await loading;
}

/**
 * The Anthropic table's key for a model id, so "anthropic/claude-opus-5.6"
 * (an OpenRouter slug) and "claude-opus-5-6" price the same.
 */
function anthropicKey(model: string): string {
  return model
    .replace(/^anthropic\//, '')
    .replace(/^~/, '')
    .replace(/\./g, '-')
    .replace(/:.*$/, '');
}

/** The price of a model, or null when nothing is known about it. */
export function pricingFor(model: string): ModelPricing | null {
  const listed = catalog.get(model)?.pricing;
  if (listed) return listed;
  return (
    ANTHROPIC_PRICING[model] ?? ANTHROPIC_PRICING[anthropicKey(model)] ?? null
  );
}

/** What an OpenRouter model accepts, or null when the list has not been read. */
export function capabilitiesFor(model: string): ModelCapabilities | null {
  return catalog.get(model)?.capabilities ?? null;
}

/**
 * Whether a direct Anthropic model takes `output_config.effort`. Older models
 * (Sonnet 4.5, Haiku 4.5 and before) reject it.
 */
export function anthropicSupportsEffort(model: string): boolean {
  const key = anthropicKey(model);
  return (
    /^claude-(fable|mythos)-/.test(key) ||
    /^claude-opus-(5|4-[5-9])/.test(key) ||
    /^claude-sonnet-(5|4-6)/.test(key) ||
    /^claude-haiku-5/.test(key)
  );
}
