import { expect, it } from 'vitest';
import { createContactSchema, updateContactSchema } from './contact';

it('defaults new contacts to leads with an unknown source', () => {
  expect(createContactSchema.parse({ firstName: 'Sam', lastName: 'Ali' })).toMatchObject({
    status: 'lead',
    source: 'other',
  });
});

it('keeps omitted fields out of partial updates', () => {
  expect(updateContactSchema.parse({ firstName: ' Sam ' })).toStrictEqual({ firstName: 'Sam' });
  expect(updateContactSchema.parse({})).toStrictEqual({});
});

it('accepts explicit status, source and field clearing on update', () => {
  const change = { status: 'customer', source: 'referral', notes: null };
  expect(updateContactSchema.parse(change)).toStrictEqual(change);
});
