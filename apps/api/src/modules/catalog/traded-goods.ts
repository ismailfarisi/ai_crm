import { createHash } from 'crypto';
import { In, IsNull, type EntityManager } from 'typeorm';
import {
  tradedGoodsOf,
  type MaterialUom,
  type QuoteLineItem,
  type TradedGoods,
} from '@saas/shared';
import { baseCurrencyFor, fxRateFor } from '../finance/fx';
import { Supplier } from '../purchasing/entities/supplier.entity';
import { SupplierMaterial } from '../purchasing/entities/supplier-material.entity';
import { CatalogItem } from './entities/catalog-item.entity';
import { Material } from './entities/material.entity';

/*
 * Goods bought and resold are kept in stock like any material: that is what
 * lets a purchase order receive them, freight and duty raise their cost, and a
 * delivery move that cost into the profit report. These find or make the stock
 * item behind each one. Plain functions over an `EntityManager`, because an
 * order is also made where there is no DI container (see `order-provisioning`).
 */

const NAME_LENGTH = 160;

/** Line items are JSON, so an id is only as good as whoever wrote it. */
const isId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

/** Two long descriptions that differ only at the end stay two products. */
function shelfName(name: string): string {
  if (name.length <= NAME_LENGTH) return name;
  const mark = createHash('sha256').update(name).digest('hex').slice(0, 6);
  return `${name.slice(0, NAME_LENGTH - 8).trimEnd()}… ${mark}`;
}

/** The stock item of this name and unit, made when there is none. */
export async function stockItemFor(
  manager: EntityManager,
  tenantId: string,
  goods: { name: string; uom: MaterialUom; unitCost: number },
): Promise<Material> {
  const name = shelfName(goods.name.trim());
  // Two orders for the same new product would otherwise make it twice.
  await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
    `stock-item:${tenantId}:${name.toLowerCase()}:${goods.uom}`,
  ]);
  const repo = manager.getRepository(Material);
  const known = await repo
    .createQueryBuilder('m')
    .where('m.tenant_id = :tenantId', { tenantId })
    .andWhere('lower(m.name) = lower(:name)', { name })
    .andWhere('m.uom = :uom', { uom: goods.uom })
    .andWhere('m.deletedAt IS NULL')
    .orderBy('m.isActive', 'DESC')
    .addOrderBy('m.createdAt', 'ASC')
    .getOne();
  if (known) return known;
  return repo.save(
    repo.create({
      tenantId,
      name,
      uom: goods.uom,
      costPerUom: Math.round(goods.unitCost * 10_000) / 10_000,
    }),
  );
}

/** What one is worth in the books' currency; 0 while the currency has no rate. */
async function inBase(
  manager: EntityManager,
  tenantId: string,
  goods: TradedGoods,
): Promise<number> {
  const rate = await fxRateFor(manager, tenantId, goods.currency).catch(
    () => 0,
  );
  return goods.supplierPrice * rate;
}

/**
 * Keeps the supplier the goods were quoted from, with the price in the
 * supplier's own currency, so buying them is one step. A price already on file
 * is left as it is.
 */
async function rememberSupplier(
  manager: EntityManager,
  tenantId: string,
  materialId: string,
  goods: TradedGoods,
  unitCost: number,
): Promise<void> {
  if (!isId(goods.supplierId) || !(unitCost > 0)) return;
  const repo = manager.getRepository(SupplierMaterial);
  const known = await repo.find({ where: { tenantId, materialId } });
  if (known.some((row) => row.supplierId === goods.supplierId)) return;
  const supplier = await manager.getRepository(Supplier).findOne({
    where: { id: goods.supplierId, tenantId, deletedAt: IsNull() },
  });
  if (!supplier) return;
  const base = await baseCurrencyFor(manager, tenantId);
  const theirs = supplier.currency ?? base;
  const price =
    theirs === (goods.currency ?? base)
      ? goods.supplierPrice
      : unitCost /
        (await fxRateFor(manager, tenantId, theirs).catch(() => NaN));
  if (!Number.isFinite(price)) return;
  await repo.save(
    repo.create({
      tenantId,
      supplierId: supplier.id,
      materialId,
      unitCost: Math.round(price * 10_000) / 10_000,
      minOrderQty: goods.minimumOrder,
      leadTimeDays: goods.leadTimeDays,
      isPreferred: !known.some((row) => row.isPreferred),
    }),
  );
}

/**
 * The stock item behind each line of a quote, by the line's id: the one the
 * product list names, or the one for goods typed as bought and resold. A line
 * the shop makes, or a service, has none.
 */
export async function stockItemsForLines(
  manager: EntityManager,
  tenantId: string,
  items: QuoteLineItem[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const listed = items.filter((item) => isId(item.catalogItemId));
  if (listed.length) {
    const products = await manager.getRepository(CatalogItem).find({
      where: {
        tenantId,
        id: In([...new Set(listed.map((item) => item.catalogItemId!))]),
      },
    });
    for (const item of listed) {
      const stock = products.find((p) => p.id === item.catalogItemId);
      if (stock?.stockMaterialId) out.set(item.id, stock.stockMaterialId);
    }
  }
  for (const item of items) {
    const goods = tradedGoodsOf(item);
    if (!goods) continue;
    const unitCost = await inBase(manager, tenantId, goods);
    const material = await stockItemFor(manager, tenantId, {
      ...goods,
      unitCost,
    });
    await rememberSupplier(manager, tenantId, material.id, goods, unitCost);
    out.set(item.id, material.id);
  }
  return out;
}
