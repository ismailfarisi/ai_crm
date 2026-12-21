import test from 'node:test';
import assert from 'node:assert/strict';
import { benchmark, rankCatalog } from './evaluate-retrieval.mjs';

const item = { tenant: 'a', model: 'synthetic', active: true, roles: ['sales'], version: 3, currentVersion: 3,
  id: 'gift', sku: 'BOX-7', name: 'Presentation case', vector: [1, 0] };
const query = { tenant: 'a', role: 'sales', text: 'luxury gift box', model: 'synthetic', vector: [1, 0], relevant: ['gift'] };

test('excludes foreign, inactive, restricted and obsolete items before scoring', () => {
  const hidden = [{ tenant: 'b' }, { active: false }, { roles: ['owner'] }, { currentVersion: 4 }]
    .map((extra, i) => ({ ...item, id: String(i), vector: [], ...extra }));
  const result = rankCatalog([item, ...hidden], { ...query, text: 'BOX-7' });
  assert.deepEqual(result.lexical, [{id: 'gift', version: 3}]);
  assert.deepEqual(result.hybrid, result.lexical);
});

test('reports recall on a paraphrase without outputting customer text', () => {
  const result = benchmark({ catalog: [item], queries: [query] });
  assert.equal(result.lexicalRecallAt5, 0);
  assert.equal(result.hybridRecallAt5, 1);
  assert.ok(!JSON.stringify(result).includes(query.text));
});

test('exact SKU wins even against higher vector scores and the list is bounded', () => {
  const others = Array.from({length: 8}, (_, i) => ({...item, id: String(i), sku: 'BOX-7-' + i}));
  const result = rankCatalog([...others, {...item, vector: [0, 1]}], {...query, text: 'box-7'});
  assert.equal(result.hybrid.length, 5);
  assert.equal(result.hybrid[0].id, item.id);
});

test('fails closed on missing scopes and incomparable vectors', () => {
  assert.throws(() => rankCatalog([item], {...query, tenant: ''}));
  assert.throws(() => rankCatalog([item], {...query, model: 'other'}));
  assert.throws(() => rankCatalog([item], {...query, vector: [1]}));
  assert.throws(() => benchmark({catalog: [], queries: []}));
});
