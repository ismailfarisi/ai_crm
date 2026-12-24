import { CHANNEL_SKILLS, PERMISSIONS, type Permission } from '@saas/shared';
import { SkillRegistry } from './skill.registry';
import { DeliveryDispatchSkill } from './delivery-dispatch.skill';
import { SalesOrderFromDocumentSkill } from './sales-order-from-document.skill';
import { QuoteApproveSkill } from './quote-approve.skill';
import { QuoteCreateSkill } from './quote-create.skill';
import { PurchaseOrderCreateSkill } from './purchase-order-create.skill';
import { WorkOrderLogTimeSkill } from './work-order-log-time.skill';
import { WorkOrderManageSkill } from './work-order-manage.skill';
import { WorkOrderQuerySkill } from './work-order-query.skill';

describe('SkillRegistry', () => {
  let registry: SkillRegistry;

  beforeEach(() => {
    registry = new SkillRegistry(
      {} as any, // quotes
      {} as any, // invoices
      {} as any, // purchasing
      {} as any, // production
      {} as any, // deliveryNotes
      {} as any, // orders
      {} as any, // contacts
      {} as any, // actors
      {} as any, // channelMessages
      {} as any, // moduleRef
      {} as any, // billCapture
      {} as any, // payables
      {} as any, // attachments
      {} as any, // expenses
      {} as any, // expenseReceipts
    );
  });

  describe('all', () => {
    it('contains all 13 skills', () => {
      const skills = registry.all();
      expect(skills).toHaveLength(13);
      expect(skills.map((s) => s.name)).toEqual([
        CHANNEL_SKILLS.QUOTE_APPROVE,
        CHANNEL_SKILLS.QUOTE_CREATE,
        CHANNEL_SKILLS.PURCHASE_ORDER_CREATE,
        CHANNEL_SKILLS.WORK_ORDER_LOG_TIME,
        CHANNEL_SKILLS.WORK_ORDER_MANAGE,
        CHANNEL_SKILLS.WORK_ORDER_QUERY,
        CHANNEL_SKILLS.DELIVERY_DISPATCH,
        CHANNEL_SKILLS.SALES_ORDER_FROM_DOCUMENT,
        CHANNEL_SKILLS.CHASER_SEND,
        CHANNEL_SKILLS.CHANNEL_THREAD_READ,
        CHANNEL_SKILLS.CHANNEL_MESSAGE_SEND,
        CHANNEL_SKILLS.BILL_FROM_DOCUMENT,
        CHANNEL_SKILLS.EXPENSE_FROM_DOCUMENT,
      ]);
    });

    it('offers the receipt skill to anyone who may submit expenses, on chat only', () => {
      const names = (surface: 'assistant' | 'channel') =>
        registry
          .permittedFor([PERMISSIONS.EXPENSE_SUBMIT], surface)
          .map((s) => s.name);
      expect(names('channel')).toContain(CHANNEL_SKILLS.EXPENSE_FROM_DOCUMENT);
      expect(names('assistant')).not.toContain(
        CHANNEL_SKILLS.EXPENSE_FROM_DOCUMENT,
      );
    });
  });

  describe('byName', () => {
    it('returns QuoteCreateSkill for quote.create', () => {
      const skill = registry.byName(CHANNEL_SKILLS.QUOTE_CREATE);
      expect(skill).toBeInstanceOf(QuoteCreateSkill);
      expect(skill?.name).toBe(CHANNEL_SKILLS.QUOTE_CREATE);
    });

    it('returns DeliveryDispatchSkill for delivery.dispatch', () => {
      const skill = registry.byName(CHANNEL_SKILLS.DELIVERY_DISPATCH);
      expect(skill).toBeInstanceOf(DeliveryDispatchSkill);
      expect(skill?.name).toBe(CHANNEL_SKILLS.DELIVERY_DISPATCH);
    });

    it('returns SalesOrderFromDocumentSkill for sales_order.from_document', () => {
      const skill = registry.byName(CHANNEL_SKILLS.SALES_ORDER_FROM_DOCUMENT);
      expect(skill).toBeInstanceOf(SalesOrderFromDocumentSkill);
      expect(skill?.name).toBe(CHANNEL_SKILLS.SALES_ORDER_FROM_DOCUMENT);
    });

    it('returns QuoteApproveSkill for quote.approve', () => {
      const skill = registry.byName(CHANNEL_SKILLS.QUOTE_APPROVE);
      expect(skill).toBeInstanceOf(QuoteApproveSkill);
    });

    it('returns PurchaseOrderCreateSkill for purchase_order.create', () => {
      const skill = registry.byName(CHANNEL_SKILLS.PURCHASE_ORDER_CREATE);
      expect(skill).toBeInstanceOf(PurchaseOrderCreateSkill);
    });

    it('returns WorkOrderLogTimeSkill for work_order.log_time', () => {
      const skill = registry.byName(CHANNEL_SKILLS.WORK_ORDER_LOG_TIME);
      expect(skill).toBeInstanceOf(WorkOrderLogTimeSkill);
    });

    it('returns WorkOrderManageSkill for work_order.manage', () => {
      const skill = registry.byName(CHANNEL_SKILLS.WORK_ORDER_MANAGE);
      expect(skill).toBeInstanceOf(WorkOrderManageSkill);
    });

    it('returns WorkOrderQuerySkill for work_order.query', () => {
      const skill = registry.byName(CHANNEL_SKILLS.WORK_ORDER_QUERY);
      expect(skill).toBeInstanceOf(WorkOrderQuerySkill);
    });

    it('returns undefined for an unknown skill name', () => {
      const skill = registry.byName('unknown.skill' as any);
      expect(skill).toBeUndefined();
    });
  });

  describe('permittedFor', () => {
    it('returns empty array when user has no permissions', () => {
      expect(registry.permittedFor([])).toEqual([]);
    });

    it('returns empty array when user permissions do not match any skill', () => {
      expect(registry.permittedFor([PERMISSIONS.QUOTE_READ])).toEqual([]);
    });

    it('never offers the follow-up sender, which only its own YES prompt reaches', () => {
      const everything = Object.values(PERMISSIONS);
      for (const surface of [undefined, 'channel', 'assistant', 'automation'] as const) {
        expect(
          registry.permittedFor(everything, surface).map((s) => s.name),
        ).not.toContain(CHANNEL_SKILLS.CHASER_SEND);
      }
      expect(registry.byName(CHANNEL_SKILLS.CHASER_SEND)).toBeDefined();
    });

    it('returns only DeliveryDispatchSkill when user has DELIVERY_NOTE_DISPATCH permission', () => {
      const permitted = registry.permittedFor([
        PERMISSIONS.DELIVERY_NOTE_DISPATCH,
      ]);
      expect(permitted).toHaveLength(1);
      expect(permitted[0]).toBeInstanceOf(DeliveryDispatchSkill);
      expect(permitted[0].name).toBe(CHANNEL_SKILLS.DELIVERY_DISPATCH);
    });

    it('returns only SalesOrderFromDocumentSkill when user has SALES_ORDER_UPDATE permission', () => {
      const permitted = registry.permittedFor([PERMISSIONS.SALES_ORDER_UPDATE]);
      expect(permitted).toHaveLength(1);
      expect(permitted[0]).toBeInstanceOf(SalesOrderFromDocumentSkill);
      expect(permitted[0].name).toBe(CHANNEL_SKILLS.SALES_ORDER_FROM_DOCUMENT);
    });

    it('returns both newly added skills when user has both permissions', () => {
      const permitted = registry.permittedFor([
        PERMISSIONS.DELIVERY_NOTE_DISPATCH,
        PERMISSIONS.SALES_ORDER_UPDATE,
      ]);
      expect(permitted).toHaveLength(2);
      expect(permitted.map((s) => s.name)).toEqual([
        CHANNEL_SKILLS.DELIVERY_DISPATCH,
        CHANNEL_SKILLS.SALES_ORDER_FROM_DOCUMENT,
      ]);
    });

    it('returns all 10 skills when user has all required permissions', () => {
      const allPermissions: Permission[] = [
        PERMISSIONS.QUOTE_APPROVE,
        PERMISSIONS.QUOTE_CREATE,
        PERMISSIONS.PURCHASE_ORDER_CREATE,
        PERMISSIONS.WORK_ORDER_EXECUTE,
        PERMISSIONS.WORK_ORDER_READ,
        PERMISSIONS.CHANNEL_READ,
        PERMISSIONS.CHANNEL_SEND,
        PERMISSIONS.DELIVERY_NOTE_DISPATCH,
        PERMISSIONS.SALES_ORDER_UPDATE,
      ];
      const permitted = registry.permittedFor(allPermissions);
      expect(permitted).toHaveLength(10);
      expect(permitted.map((s) => s.name)).toEqual([
        CHANNEL_SKILLS.QUOTE_APPROVE,
        CHANNEL_SKILLS.QUOTE_CREATE,
        CHANNEL_SKILLS.PURCHASE_ORDER_CREATE,
        CHANNEL_SKILLS.WORK_ORDER_LOG_TIME,
        CHANNEL_SKILLS.WORK_ORDER_MANAGE,
        CHANNEL_SKILLS.WORK_ORDER_QUERY,
        CHANNEL_SKILLS.DELIVERY_DISPATCH,
        CHANNEL_SKILLS.SALES_ORDER_FROM_DOCUMENT,
        CHANNEL_SKILLS.CHANNEL_THREAD_READ,
        CHANNEL_SKILLS.CHANNEL_MESSAGE_SEND,
      ]);
    });
  });

  it('offers the send tool only to users holding channel:send (Review Focus #5)', () => {
    const names = (perms: string[]) => registry.permittedFor(perms as any).map((s) => s.name);
    expect(names(['channel:read'])).toContain('channel_thread.read');
    expect(names(['channel:read'])).not.toContain('channel_message.send');
    expect(names(['channel:read', 'channel:send'])).toContain('channel_message.send');
  });

  describe('surfaces', () => {
    const perms = [
      PERMISSIONS.QUOTE_APPROVE,
      PERMISSIONS.WORK_ORDER_READ,
      PERMISSIONS.CHANNEL_READ,
      PERMISSIONS.CHANNEL_SEND,
    ];
    const channelSkills = [CHANNEL_SKILLS.CHANNEL_THREAD_READ, CHANNEL_SKILLS.CHANNEL_MESSAGE_SEND];

    it('offers the channel skills on the assistant surface only', () => {
      const on = (surface: 'assistant' | 'channel' | 'automation') =>
        registry.permittedFor(perms, surface).map((s) => s.name);
      expect(on('assistant')).toEqual(expect.arrayContaining(channelSkills));
      for (const surface of ['channel', 'automation'] as const) {
        for (const name of channelSkills) expect(on(surface)).not.toContain(name);
      }
    });

    it('leaves skills without a surface list available everywhere', () => {
      const unrestricted = registry.all().filter((s) => !s.surfaces).map((s) => s.name);
      expect(unrestricted).toHaveLength(8);
      for (const surface of ['assistant', 'channel', 'automation'] as const) {
        const names = registry.permittedFor(perms, surface).map((s) => s.name);
        expect(names).toEqual(expect.arrayContaining([CHANNEL_SKILLS.QUOTE_APPROVE, CHANNEL_SKILLS.WORK_ORDER_QUERY]));
      }
    });
  });
});
