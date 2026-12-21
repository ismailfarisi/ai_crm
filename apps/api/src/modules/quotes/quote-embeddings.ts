import { createHash } from 'node:crypto';

// Random indexing projects context features into a fixed-size dense space.
// Seed contexts provide bilingual matches even in a brand-new workspace.
const contexts = [
  'box boxes carton cartons صندوق صناديق علبة علب',
  'rigid hardcover hardboard صلب صلبة مقوى',
  'gift gifts gifting هدايا هدية',
  'magnet magnetic magnets مغناطيس مغناطيسي مغناطيسية',
  'luxury premium luxurious فاخر فاخرة',
  'case cases presentation حافظة عرض',
  'drawer sliding slide matchbox درج سحاب',
  'folding foldable collapsible طي قابلة',
  'corrugated flute fluted مموج مموجة',
  'shipping mailer postal delivery شحن بريد توصيل',
  'insert inserts inlay tray trays صينية صواني',
  'cushion padding foam إسفنج فوم',
  'velvet velour مخمل مخملي',
  'leather جلد جلدي',
  'foil foiled foiling تذهيب',
  'gold golden ذهب ذهبي ذهبية',
  'silver فضة فضي فضية',
  'emboss embossing embossed بارز بارزة',
  'deboss debossed debossing غائر غائرة',
  'bag bags tote حقيبة حقائب كيس أكياس',
  'pouch pouches جراب',
  'ribbon ribbons شريط شرائط',
  'label labels sticker stickers ملصق ملصقات',
  'sleeve sleeves غلاف أغلفة',
  'perfume fragrance fragrances scent عطر عطور',
  'chocolate chocolates شوكولاتة شوكولاته',
  'dates تمر تمور',
  'coffee gahwa qahwa قهوة',
  'cup cups finjan فناجين فنجان كوب أكواب',
  'bottle bottles flask زجاجة زجاجات قارورة',
  'wood wooden timber خشب خشبي خشبية',
  'recyclable recycled sustainable مستدام تدوير',
];

function tokenize(text: string) {
  const words =
    text
      .slice(0, 512)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0640]/g, '')
      .replace(/[أإآ]/g, 'ا')
      .match(/\p{L}{3,}/gu) ?? [];
  return [...new Set(words.map((t) => t.replace(/^ال(?=.{3})/u, '')))]
    .filter(
      (t) => !['the', 'with', 'and', 'for', 'from', 'مع', 'من'].includes(t),
    )
    .slice(0, 16);
}

const dimensions = 256;
type Vector = Float32Array;
function project(feature: string): Vector {
  const bits = createHash('sha256').update(feature).digest();
  return Float32Array.from({ length: dimensions }, (_, i) =>
    bits[i >> 3] & (1 << (i % 8)) ? 1 : -1,
  );
}
function add(target: Vector, source: Vector) {
  for (let i = 0; i < dimensions; i++) target[i] += source[i];
}
function dot(a: Vector, b: Vector) {
  let sum = 0;
  for (let i = 0; i < dimensions; i++) sum += a[i] * b[i];
  return sum;
}
function unit(v: Vector) {
  const length = Math.sqrt(dot(v, v));
  if (length) for (let i = 0; i < dimensions; i++) v[i] /= length;
  return v;
}
const seeds = new Map<string, Vector>();
for (const context of contexts) {
  const vector = unit(project(context));
  for (const word of tokenize(context)) seeds.set(word, vector);
}

// Learn unknown terms from at least two distinct neighboring words.
// Keep every learned association request-local and bound CPU for long lines.
export function semanticScores(
  query: string,
  descriptions: string[],
): number[] {
  const docs = descriptions.map(tokenize);
  const neighbors = new Map<string, Set<string>>();
  for (const words of docs) {
    for (const word of words) {
      if (seeds.has(word)) continue;
      const set = neighbors.get(word) ?? new Set<string>();
      for (const other of words)
        if (other !== word && set.size < 32) set.add(other);
      neighbors.set(word, set);
    }
  }
  const features = new Map<string, Vector>();
  const vocabulary = new Map(seeds);
  for (const [word, others] of neighbors) {
    if (others.size < 2) continue;
    const v = new Float32Array(dimensions);
    for (const other of others) {
      const context = features.get(other) ?? project(other);
      features.set(other, context);
      add(v, context);
    }
    vocabulary.set(word, unit(v));
  }
  function embed(words: string[]) {
    const v = new Float32Array(dimensions);
    for (const word of words) {
      const vector = vocabulary.get(word);
      if (vector) add(v, vector);
    }
    return unit(v);
  }
  const target = embed(tokenize(query));
  return docs.map((words) => {
    const similarity = dot(target, embed(words));
    return similarity >= 0.55 ? Math.min(1, similarity) : 0;
  });
}
