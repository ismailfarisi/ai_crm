import { z } from 'zod';
import type { AiActor, AiService } from './ai.service';
import {
  AiIncompleteAnswerError,
  type AiStructuredOptions,
} from './interfaces/ai-provider.interface';

/** Thrown by a check to say, in words the model can act on, what to correct. */
export class AnswerProblem extends Error {}

/**
 * A structured answer that has passed the caller's own check.
 *
 * Small models follow a schema and still name a job "1", or leave out half of
 * what was asked. An answer the check refuses goes back once with the reason,
 * and this time the model thinks first. `check` returns the value to
 * use or throws; on the last attempt it is told so, and may keep the part that
 * is sound rather than lose everything.
 */
export async function generateChecked<T>(
  ai: Pick<AiService, 'generateStructured'>,
  feature: string,
  options: AiStructuredOptions,
  actor: AiActor,
  check: (data: unknown, last: boolean) => T,
): Promise<{ data: T; model: string; corrected: boolean }> {
  const first = await ai.generateStructured<unknown>(feature, options, actor);
  try {
    return {
      data: check(first.data, false),
      model: first.model,
      corrected: false,
    };
  } catch (err) {
    const second = await ai.generateStructured<unknown>(
      feature,
      {
        ...options,
        ...(options.effort === 'none' ? { effort: 'low' as const } : {}),
        messages: [
          ...options.messages,
          { role: 'assistant', content: JSON.stringify(first.data) },
          {
            role: 'user',
            content: `That answer cannot be used: ${problemIn(err)}\nAnswer again in full, with that corrected.`,
          },
        ],
      },
      actor,
    );
    return {
      data: check(second.data, true),
      model: second.model,
      corrected: true,
    };
  }
}

/**
 * Calls once more when the answer came back cut off or was not JSON. Thinking
 * shares the output cap and some models spend all of it there, so the second
 * call goes without.
 */
export async function retryIncomplete<T>(
  options: AiStructuredOptions,
  call: (options: AiStructuredOptions) => Promise<T>,
): Promise<T> {
  try {
    return await call(options);
  } catch (err) {
    if (!(err instanceof AiIncompleteAnswerError)) throw err;
    return call({ ...options, effort: 'none' });
  }
}

function problemIn(err: unknown): string {
  if (err instanceof AnswerProblem) return err.message;
  if (err instanceof z.ZodError) {
    return err.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || 'answer'}: ${i.message}`)
      .join('; ');
  }
  // Anything else is a fault in the check, not in the answer.
  throw err;
}
