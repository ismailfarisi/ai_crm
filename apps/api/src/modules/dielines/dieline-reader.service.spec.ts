import {
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DIELINE_READING_JSON_SCHEMA, type DielineSpec } from '@saas/shared';
import type { AiService } from '../ai/ai.service';
import type {
  AiContentBlock,
  AiStructuredOptions,
} from '../ai/interfaces/ai-provider.interface';
import { answerForm } from './testing/answer-form';
import { DielineReaderService } from './dieline-reader.service';

/**
 * The model is replaced by scripted answers: these prove what happens to an
 * answer, not that a model gives a good one.
 */
const actor = { organizationId: 'org-1', userId: 'user-1' };
const box = (over: Partial<DielineSpec> = {}): DielineSpec => ({
  title: 'Dates box',
  style: 'rigid_lid_and_base',
  length_mm: 200,
  width_mm: 150,
  height_mm: 50,
  ...over,
});

function setup(...answers: unknown[]) {
  const calls: { feature: string; options: AiStructuredOptions }[] = [];
  const generateStructured = jest.fn(
    (feature: string, options: AiStructuredOptions) => {
      calls.push({ feature, options });
      return Promise.resolve({
        data: answers[Math.min(calls.length, answers.length) - 1],
        model: 'stub-model',
      });
    },
  );
  return {
    calls,
    reader: new DielineReaderService({
      generateStructured,
    } as unknown as AiService),
  };
}
const said = (options: AiStructuredOptions) =>
  options.messages
    .flatMap((m) =>
      typeof m.content === 'string'
        ? [m.content]
        : m.content.map((c: AiContentBlock) =>
            c.type === 'text' ? c.text : '',
          ),
    )
    .join('\n');

describe('DielineReaderService', () => {
  it('reads each box a request asks for', async () => {
    const { reader, calls } = setup({
      boxes: [
        answerForm(box(), ['A brass clasp.']),
        answerForm(box({ title: 'Oval box', footprint: 'oval' })),
      ],
    });
    const { boxes, model } = await reader.read(
      actor,
      'A box 20 x 15 x 5 cm with a brass clasp, and an oval one the same size',
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].feature).toBe('dieline.read');
    expect(calls[0].options.jsonSchema).toBe(DIELINE_READING_JSON_SCHEMA);
    expect(model).toBe('stub-model');
    expect(
      boxes.map((b) => [b.spec.title, b.notCovered, b.unconfirmedSizes]),
    ).toEqual([
      ['Dates box', ['A brass clasp.'], []],
      ['Oval box', [], []],
    ]);
  });

  it('sends a size the request never gives back once, then leaves it for a person to confirm', async () => {
    const guess = { boxes: [answerForm(box())] };
    const { reader, calls } = setup(guess, guess);
    const { boxes } = await reader.read(actor, 'A dates box, 20 x 15 cm');
    expect(calls).toHaveLength(2);
    expect(said(calls[1].options)).toContain(
      'The request does not say height 50 mm.',
    );
    expect(boxes[0].unconfirmedSizes).toEqual(['height 50 mm']);
  });

  it('takes the corrected answer', async () => {
    const pocket = (from_centre_x_mm: number) => ({
      shape: 'round' as const,
      width_mm: 60,
      height_mm: 60,
      from_centre_x_mm,
      label: 'cup',
    });
    const spec = (x: number) =>
      box({ insert: { kind: 'foam', pockets: [pocket(-x), pocket(x)] } });
    const { reader, calls } = setup(
      { boxes: [answerForm(spec(20))] },
      { boxes: [answerForm(spec(45))] },
    );
    const { boxes } = await reader.read(
      actor,
      '20 x 15 x 5 cm box with foam for two 6 cm cups',
    );
    expect(said(calls[1].options)).toContain('The cup and cup overlap.');
    expect(boxes[0].spec.insert?.pockets?.[1].from_centre_x_mm).toBe(45);
  });

  it('leaves a missing size missing, without asking the model to fill it in', async () => {
    const { reader, calls } = setup({
      boxes: [answerForm(box({ height_mm: null }))],
    });
    const { boxes } = await reader.read(actor, 'A dates box 20 x 15 cm');
    expect(calls).toHaveLength(1);
    expect(boxes[0].spec.height_mm).toBeNull();
  });

  it('keeps a box that cannot be made as it was asked for, so the reasons show', async () => {
    const heart = {
      boxes: [answerForm(box({ style: 'rigid_drawer', footprint: 'heart' }))],
    };
    const { reader, calls } = setup(heart, heart);
    const { boxes } = await reader.read(
      actor,
      'heart drawer box 200x150x50 mm',
    );
    expect(calls).toHaveLength(2);
    expect(boxes[0].spec.footprint).toBe('heart');
  });

  it('marks every size read off a picture for a person to confirm', async () => {
    const { reader, calls } = setup({ boxes: [answerForm(box())] });
    const { boxes } = await reader.read(
      actor,
      '',
      file('image/png', '89504e470d0a1a0a00'),
    );
    expect(calls[0].options.messages[0].content[0]).toMatchObject({
      type: 'image',
    });
    expect(boxes[0].unconfirmedSizes).toEqual([
      'length 200 mm',
      'width 150 mm',
      'height 50 mm',
    ]);
  });

  it('refuses an empty request, a file that is not what it says, and a request with no box', async () => {
    const { reader, calls } = setup({ boxes: [] });
    await expect(reader.read(actor, '')).rejects.toThrow(BadRequestException);
    await expect(
      reader.read(actor, '', file('application/pdf', '3c68746d6c3e')),
    ).rejects.toThrow(BadRequestException);
    await expect(
      reader.read(actor, 'x', file('image/svg+xml', '3c737667')),
    ).rejects.toThrow(BadRequestException);
    expect(calls).toHaveLength(0);
    await expect(reader.read(actor, 'Thanks, see you Sunday')).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('changes a box and hands back the whole description', async () => {
    const { reader, calls } = setup({
      boxes: [answerForm(box({ covering: 'pu_leather' }))],
    });
    const { reading } = await reader.change(
      actor,
      box({ covering: null }),
      'Cover it in PU leather',
    );
    expect(calls[0].feature).toBe('dieline.change');
    expect(said(calls[0].options)).toContain('"length_mm":200');
    expect(said(calls[0].options)).not.toContain('null');
    expect(reading.spec.covering).toBe('pu_leather');
  });
});

const file = (mimetype: string, hex: string) => ({
  originalname: 'file',
  mimetype,
  size: hex.length / 2,
  buffer: Buffer.from(hex, 'hex'),
});
