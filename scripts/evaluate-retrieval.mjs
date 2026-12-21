/** Offline shadow evaluation. No production queries, provider calls or writes. */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

function cosine(a, b) {
  if (!a.length || a.length !== b.length || !a.every(Number.isFinite) || !b.every(Number.isFinite)) {
    throw new Error('Expected finite embeddings from the same model and dimension');
  }
  const denominator = Math.hypot(...a) * Math.hypot(...b);
  if (!denominator) throw new Error('Embedding cannot be zero');
  return a.reduce((sum, v, i) => sum + v * b[i], 0) / denominator;
}

export function rankCatalog(catalog, query) {
  if (!query.tenant || !query.role || !query.model || !query.text.trim()) throw new Error('Missing query scope');
  const visible = catalog.filter(d => d.tenant === query.tenant && d.active === true &&
    d.roles.includes(query.role) && d.version === d.currentVersion && Number.isInteger(d.version));
  if (new Set(visible.map(d => d.id)).size !== visible.length) throw new Error('Duplicate active document');
  const text = query.text.toLowerCase().trim();
  const words = text.split(/\s+/).map(w => w.replace(/[%_\\]/g, '')).filter(w => w.length >= 2).slice(0, 6);
  const exact = d => d.sku.toLowerCase() === text ? 2 : Number(d.name.toLowerCase() === text);
  const stable = (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  const lexical = visible.filter(d => words.length && words.every(w =>
    d.name.toLowerCase().includes(w) || d.sku.toLowerCase().includes(w)))
    .sort((a, b) => exact(b) - exact(a) || stable(a, b));
  const semantic = visible.map(d => {
    if (d.model !== query.model) throw new Error('Incompatible embedding model');
    return { d, score: cosine(query.vector, d.vector) };
  }).filter(hit => hit.score > 0).sort((a, b) => b.score - a.score || stable(a.d, b.d));
  const scores = new Map();
  for (const ranking of [lexical, semantic.map(hit => hit.d)]) {
    ranking.slice(0, 50).forEach((d, index) => scores.set(d, (scores.get(d) ?? 0) + 1 / (61 + index)));
  }
  const hybrid = [...scores.keys()].sort((a, b) => exact(b) - exact(a) || scores.get(b) - scores.get(a) || stable(a, b));
  const project = rows => rows.slice(0, 5).map(({ id, version }) => ({ id, version }));
  return { lexical: project(lexical), hybrid: project(hybrid) };
}

export function benchmark({ catalog, queries }) {
  if (!queries.length) throw new Error('A benchmark requires labeled queries');
  const start = performance.now();
  const totals = { lexical: 0, hybrid: 0 };
  for (const query of queries) {
    const result = rankCatalog(catalog, query);
    const expected = new Set(query.relevant);
    if (!expected.size) throw new Error('Each query needs relevant document IDs');
    for (const method of Object.keys(totals)) {
      totals[method] += result[method].filter(row => expected.has(row.id)).length / expected.size;
    }
  }
  return {
    queries: queries.length,
    lexicalRecallAt5: totals.lexical / queries.length,
    hybridRecallAt5: totals.hybrid / queries.length,
    elapsedMs: performance.now() - start,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(benchmark(JSON.parse(await readFile(process.argv[2], 'utf8'))), null, 2));
}
