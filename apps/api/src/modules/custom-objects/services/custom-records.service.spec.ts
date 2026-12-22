import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PERMISSIONS } from '@saas/shared';
import { CustomRecordsService } from './custom-records.service';
import { RecordValidationService } from './record-validation.service';

const U_ONE = '00000000-0000-4000-8000-000000000001';
const U_ACTOR = '00000000-0000-4000-8000-000000000002';
const U_NEW_OWNER = '00000000-0000-4000-8000-000000000003';
const U_OTHER = '00000000-0000-4000-8000-000000000004';

const vi = typeof jest !== 'undefined' ? jest : (globalThis as any).vi;

describe('CustomRecordsService', () => {
  let service: CustomRecordsService;
  let mockRepo: any;
  let mockObjectsService: any;
  let mockValidationService: any;
  let mockEventBus: any;
  let mockQueryBuilder: any;
  let mockManager: any;
  let updatedRow: any;

  const queriesMatching = (re: RegExp) =>
    mockManager.query.mock.calls.filter(([sql]: [string]) => re.test(sql));

  beforeEach(() => {
    mockQueryBuilder = {
      where: vi.fn().mockReturnThis(),
      andWhere: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      take: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      addOrderBy: vi.fn().mockReturnThis(),
      getManyAndCount: vi.fn().mockResolvedValue([[{ id: 'rec-1', values: { serial: '123' } }], 1]),
    };

    mockRepo = {
      createQueryBuilder: vi.fn().mockReturnValue(mockQueryBuilder),
      create: vi.fn((d) => d),
      save: vi.fn((e) => Promise.resolve({ id: 'rec-1', ...e })),
      findOne: vi.fn(),
      softDelete: vi.fn().mockResolvedValue({ affected: 1 }),
      // users.exists: is the owner a member of this tenant?
      exists: vi.fn().mockResolvedValue(true),
    };

    // Inside a transaction the service uses manager.getRepository(CustomRecord)
    // (the same mock repo) and raw manager.query for locks / atomic updates.
    mockManager = {
      getRepository: vi.fn(() => mockRepo),
      query: vi.fn(async (sql: string) => {
        if (/^\s*UPDATE "custom_records"/.test(sql)) {
          return [[updatedRow], 1];
        }
        return [];
      }),
    };
    mockRepo.manager = { transaction: vi.fn((cb: any) => cb(mockManager)) };
    updatedRow = { values: { serial: '123', color: 'red' }, owner_id: U_NEW_OWNER };

    mockObjectsService = {
      getBySlug: vi.fn().mockResolvedValue({
        id: 'obj-1',
        slug: 'machinery',
        primaryAttributeSlug: 'serial',
        attributes: [{ slug: 'serial', type: 'text', isRequired: true }],
      }),
    };

    mockValidationService = {
      validate: vi.fn((attrs, vals) => vals),
    };

    mockEventBus = {
      publish: vi.fn().mockResolvedValue(undefined),
      computeChangedFields: vi.fn((before, after) => {
        const b = before ?? {};
        const a = after ?? {};
        const allKeys = Array.from(new Set([...Object.keys(b), ...Object.keys(a)]));
        return allKeys.filter((k) => b[k] !== a[k]).sort();
      }),
    };

    service = new CustomRecordsService(
      mockRepo as any,
      mockObjectsService as any,
      mockValidationService as any,
      mockEventBus as any,
    );
  });

  describe('create', () => {
    it('creates record after dynamic validation', async () => {
      const result = await service.create(
        'tenant-1',
        'machinery',
        { ownerId: U_ONE, values: { serial: '123' } },
        { id: U_ONE, permissions: [PERMISSIONS.CUSTOM_RECORD_CREATE] },
      );

      expect(mockObjectsService.getBySlug).toHaveBeenCalledWith('tenant-1', 'machinery');
      expect(mockValidationService.validate).toHaveBeenCalledWith(
        [{ slug: 'serial', type: 'text', isRequired: true }],
        { serial: '123' },
      );
      expect(mockRepo.create).toHaveBeenCalledWith({
        tenantId: 'tenant-1',
        objectId: 'obj-1',
        ownerId: U_ONE,
        values: { serial: '123' },
      });
      expect(result.id).toBe('rec-1');
    });

    it('defaults ownerId to actor.id if not provided', async () => {
      await service.create(
        'tenant-1',
        'machinery',
        { values: { serial: '123' } },
        { id: U_ACTOR, permissions: [PERMISSIONS.CUSTOM_RECORD_CREATE] },
      );

      expect(mockRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ ownerId: U_ACTOR }),
      );
    });

    it('inserts inside a transaction', async () => {
      await service.create(
        'tenant-1',
        'machinery',
        { values: { serial: '123' } },
        { id: U_ONE, permissions: [PERMISSIONS.CUSTOM_RECORD_CREATE] },
      );
      expect(mockRepo.manager.transaction).toHaveBeenCalled();
      expect(mockRepo.save).toHaveBeenCalled();
    });

    describe('isUnique enforcement', () => {
      beforeEach(() => {
        mockObjectsService.getBySlug.mockResolvedValue({
          id: 'obj-1',
          slug: 'machinery',
          singularName: 'Machine',
          primaryAttributeSlug: 'serial',
          attributes: [
            { slug: 'serial', name: 'Serial', type: 'text', isRequired: true, isUnique: true },
            { slug: 'tag', name: 'Tag', type: 'text', isRequired: false, isUnique: true },
            { slug: 'hours', name: 'Hours', type: 'number', isRequired: false, isUnique: false },
          ],
        });
      });

      it('takes an advisory xact lock per unique (tenant, object, attribute, normalized value) before checking', async () => {
        await service.create(
          'tenant-1',
          'machinery',
          { values: { serial: '  SN-1 ', tag: 'A', hours: 3 } },
          { id: U_ONE, permissions: [PERMISSIONS.CUSTOM_RECORD_CREATE] },
        );

        const locks = queriesMatching(/pg_advisory_xact_lock/);
        expect(locks.map(([, params]: any) => params[0])).toEqual([
          'custom_record_unique:tenant-1:obj-1:serial:sn-1',
          'custom_record_unique:tenant-1:obj-1:tag:a',
        ]);
        const checks = queriesMatching(/SELECT "id" FROM "custom_records"/);
        expect(checks).toHaveLength(2);
        expect(checks[0][0]).toContain('"deletedAt" IS NULL');
        // Lock is taken before the check for the same attribute.
        const order = mockManager.query.mock.calls.map(([sql]: [string]) =>
          /pg_advisory_xact_lock/.test(sql) ? 'lock' : /SELECT "id"/.test(sql) ? 'check' : 'other',
        );
        expect(order.slice(0, 4)).toEqual(['lock', 'check', 'lock', 'check']);
        expect(mockRepo.save).toHaveBeenCalled();
      });

      it('rejects with 409 and does not insert when the value is taken', async () => {
        mockManager.query.mockImplementation(async (sql: string) =>
          /SELECT "id" FROM "custom_records"/.test(sql) ? [{ id: 'rec-other' }] : [],
        );

        await expect(
          service.create(
            'tenant-1',
            'machinery',
            { values: { serial: 'SN-1' } },
            { id: U_ONE, permissions: [PERMISSIONS.CUSTOM_RECORD_CREATE] },
          ),
        ).rejects.toThrow(ConflictException);
        expect(mockRepo.save).not.toHaveBeenCalled();
        expect(mockEventBus.publish).not.toHaveBeenCalled();
      });

      it('skips empty values', async () => {
        await service.create(
          'tenant-1',
          'machinery',
          { values: { serial: 'SN-1', tag: null } },
          { id: U_ONE, permissions: [PERMISSIONS.CUSTOM_RECORD_CREATE] },
        );
        expect(queriesMatching(/pg_advisory_xact_lock/)).toHaveLength(1);
      });
    });

    it('publishes record.created domain event with snapshot and changed fields', async () => {
      await service.create(
        'tenant-1',
        'machinery',
        { ownerId: U_ONE, values: { serial: '123' } },
        { id: U_ONE, permissions: [PERMISSIONS.CUSTOM_RECORD_CREATE] },
      );

      expect(mockEventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: 'tenant-1',
          eventType: 'record.created',
          entityType: 'custom_object',
          entityName: 'machinery',
          entityId: 'rec-1',
          actorUserId: U_ONE,
          snapshot: {
            before: null,
            after: { serial: '123' },
            changedFields: ['serial'],
          },
        }),
        { manager: mockManager },
      );
    });
  });

  describe('list', () => {
    it('scopes query to actor ownerId when actor does not have read_all permission', async () => {
      const result = await service.list(
        'tenant-1',
        'machinery',
        { page: 1, limit: 10 },
        { id: U_ACTOR, permissions: [PERMISSIONS.CUSTOM_RECORD_READ] },
      );

      expect(mockRepo.createQueryBuilder).toHaveBeenCalledWith('r');
      expect(mockQueryBuilder.where).toHaveBeenCalledWith('r.tenantId = :tenantId', { tenantId: 'tenant-1' });
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith('r.objectId = :objectId', { objectId: 'obj-1' });
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        '(r.ownerId = :userId OR r.ownerId IS NULL)',
        { userId: U_ACTOR },
      );
      expect(mockQueryBuilder.skip).toHaveBeenCalledWith(0);
      expect(mockQueryBuilder.take).toHaveBeenCalledWith(10);
      // createdAt ties (a bulk import) must not shuffle rows between pages.
      expect(mockQueryBuilder.orderBy).toHaveBeenCalledWith('r.createdAt', 'DESC');
      expect(mockQueryBuilder.addOrderBy).toHaveBeenCalledWith('r.id', 'ASC');
      expect(result.total).toBe(1);
      expect(result.items).toHaveLength(1);
    });

    it('does not scope to actor ownerId when actor has read_all permission', async () => {
      await service.list(
        'tenant-1',
        'machinery',
        {},
        { id: U_ACTOR, permissions: [PERMISSIONS.CUSTOM_RECORD_READ, PERMISSIONS.CUSTOM_RECORD_READ_ALL] },
      );

      expect(mockQueryBuilder.andWhere).not.toHaveBeenCalledWith(
        '(r.ownerId = :userId OR r.ownerId IS NULL)',
        expect.anything(),
      );
    });

    it('applies search filter on primaryAttributeSlug', async () => {
      await service.list(
        'tenant-1',
        'machinery',
        { search: 'ABC' },
        { id: U_ACTOR, permissions: [PERMISSIONS.CUSTOM_RECORD_READ_ALL] },
      );

      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'LOWER(r.values->>:primaryAttributeSlug) LIKE :search',
        { primaryAttributeSlug: 'serial', search: '%abc%' },
      );
    });

    it('binds an untrusted primary attribute slug as a query value', async () => {
      const injectedSlug = "serial') OR 1=1 --";
      mockObjectsService.getBySlug.mockResolvedValueOnce({
        id: 'obj-1',
        slug: 'machinery',
        primaryAttributeSlug: injectedSlug,
        attributes: [{ slug: 'serial', type: 'text', isRequired: true }],
      });
      await service.list(
        'tenant-1',
        'machinery',
        { search: 'ABC' },
        { id: U_ACTOR, permissions: [PERMISSIONS.CUSTOM_RECORD_READ_ALL] },
      );

      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'LOWER(r.values->>:primaryAttributeSlug) LIKE :search',
        { primaryAttributeSlug: injectedSlug, search: '%abc%' },
      );
    });

    it('applies jsonb field filters', async () => {
      await service.list(
        'tenant-1',
        'machinery',
        { filters: { status: 'active', tier: 2 } },
        { id: U_ACTOR, permissions: [PERMISSIONS.CUSTOM_RECORD_READ_ALL] },
      );

      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'r.values @> :filter_0',
        { filter_0: JSON.stringify({ status: 'active' }) },
      );
      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith(
        'r.values @> :filter_1',
        { filter_1: JSON.stringify({ tier: 2 }) },
      );
    });
  });

  describe('getById', () => {
    it('returns record when owned by actor', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'rec-1',
        tenantId: 'tenant-1',
        objectId: 'obj-1',
        ownerId: U_ACTOR,
        values: { serial: '123' },
      });

      const result = await service.getById('tenant-1', 'machinery', 'rec-1', {
        id: U_ACTOR,
        permissions: [PERMISSIONS.CUSTOM_RECORD_READ],
      });

      expect(result.id).toBe('rec-1');
      expect(mockRepo.findOne).toHaveBeenCalledWith({
        where: { id: 'rec-1', tenantId: 'tenant-1', objectId: 'obj-1' },
      });
    });

    it('returns record when actor has read_all even if owned by someone else', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'rec-1',
        tenantId: 'tenant-1',
        objectId: 'obj-1',
        ownerId: U_OTHER,
        values: { serial: '123' },
      });

      const result = await service.getById('tenant-1', 'machinery', 'rec-1', {
        id: U_ACTOR,
        permissions: [PERMISSIONS.CUSTOM_RECORD_READ, PERMISSIONS.CUSTOM_RECORD_READ_ALL],
      });

      expect(result.id).toBe('rec-1');
    });

    it('throws NotFoundException when record does not exist', async () => {
      mockRepo.findOne.mockResolvedValue(null);

      await expect(
        service.getById('tenant-1', 'machinery', 'rec-missing', {
          id: U_ACTOR,
          permissions: [PERMISSIONS.CUSTOM_RECORD_READ_ALL],
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws ForbiddenException when record owned by another and lacks read_all', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'rec-1',
        tenantId: 'tenant-1',
        objectId: 'obj-1',
        ownerId: U_OTHER,
      });

      await expect(
        service.getById('tenant-1', 'machinery', 'rec-1', {
          id: U_ACTOR,
          permissions: [PERMISSIONS.CUSTOM_RECORD_READ],
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('owner checks', () => {
    const reader = { id: U_ACTOR, permissions: [PERMISSIONS.CUSTOM_RECORD_UPDATE] };
    const allReader = {
      id: U_ACTOR,
      permissions: [PERMISSIONS.CUSTOM_RECORD_UPDATE, PERMISSIONS.CUSTOM_RECORD_READ_ALL],
    };
    const shared = () => ({
      id: 'rec-1',
      tenantId: 'tenant-1',
      objectId: 'obj-1',
      ownerId: null,
      values: { serial: '123' },
    });
    const updates = () => queriesMatching(/^\s*UPDATE "custom_records"/);

    it('rejects an ownerId that is not a UUID with 400 on create and update', async () => {
      await expect(
        service.create('tenant-1', 'machinery', { ownerId: 'nope', values: {} }, allReader),
      ).rejects.toBeInstanceOf(BadRequestException);
      mockRepo.findOne.mockResolvedValue(shared());
      await expect(
        service.update('tenant-1', 'machinery', 'rec-1', { ownerId: 'nope' }, allReader),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(updates()).toHaveLength(0);
    });

    it('rejects an owner from another tenant', async () => {
      mockRepo.exists.mockResolvedValue(false);
      await expect(
        service.create('tenant-1', 'machinery', { ownerId: U_OTHER, values: {} }, allReader),
      ).rejects.toThrow(/member of this organization/);
      expect(mockRepo.save).not.toHaveBeenCalled();
      expect(mockRepo.exists).toHaveBeenCalledWith({
        where: { id: U_OTHER, tenantId: 'tenant-1' },
      });

      mockRepo.findOne.mockResolvedValue(shared());
      await expect(
        service.update('tenant-1', 'machinery', 'rec-1', { ownerId: U_OTHER }, allReader),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(updates()).toHaveLength(0);
    });

    it('does not let someone without read_all take a shared record', async () => {
      mockRepo.findOne.mockResolvedValue(shared());
      await expect(
        service.update('tenant-1', 'machinery', 'rec-1', { ownerId: U_ACTOR }, reader),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(updates()).toHaveLength(0);
    });

    it('does not let someone without read_all give their record away', async () => {
      mockRepo.findOne.mockResolvedValue({ ...shared(), ownerId: U_ACTOR });
      await expect(
        service.update('tenant-1', 'machinery', 'rec-1', { ownerId: U_OTHER }, reader),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(updates()).toHaveLength(0);
    });

    it('lets an unchanged ownerId through for anyone who can edit the record', async () => {
      mockRepo.findOne.mockResolvedValue({ ...shared(), ownerId: U_ACTOR });
      await service.update('tenant-1', 'machinery', 'rec-1', { ownerId: U_ACTOR }, reader);
      expect(updates()).toHaveLength(1);
    });

    it('creates in the actor\'s own name when someone without read_all names another owner', async () => {
      await service.create('tenant-1', 'machinery', { ownerId: U_OTHER, values: {} }, reader);
      expect(mockRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ ownerId: U_ACTOR }),
      );
    });

    it('lets a read_all actor make a record shared again', async () => {
      mockRepo.findOne.mockResolvedValue({ ...shared(), ownerId: U_OTHER });
      await service.update('tenant-1', 'machinery', 'rec-1', { ownerId: null }, allReader);
      const [update] = updates();
      expect(update[0]).toContain('"owner_id" = $5::uuid');
      expect(update[1][4]).toBeNull();
    });
  });

  describe('update', () => {
    it('validates the merged state but writes only the patch atomically (values || patch)', async () => {
      const existing = {
        id: 'rec-1',
        tenantId: 'tenant-1',
        objectId: 'obj-1',
        ownerId: U_ACTOR,
        values: { serial: '123', color: 'blue' },
      };
      mockRepo.findOne.mockResolvedValue(existing);

      const result = await service.update(
        'tenant-1',
        'machinery',
        'rec-1',
        { values: { color: 'red' }, ownerId: U_NEW_OWNER },
        {
          id: U_ACTOR,
          permissions: [PERMISSIONS.CUSTOM_RECORD_UPDATE, PERMISSIONS.CUSTOM_RECORD_READ_ALL],
        },
      );

      expect(mockRepo.manager.transaction).toHaveBeenCalled();
      // Row locked for the read that feeds validation and the audit snapshot.
      expect(mockRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'rec-1', tenantId: 'tenant-1', objectId: 'obj-1' },
          lock: { mode: 'pessimistic_write' },
        }),
      );
      expect(mockValidationService.validate).toHaveBeenCalledWith(
        [{ slug: 'serial', type: 'text', isRequired: true }],
        { serial: '123', color: 'red' },
      );
      // Whole-object save would clobber a concurrent edit to another field.
      expect(mockRepo.save).not.toHaveBeenCalled();
      const [update] = queriesMatching(/^\s*UPDATE "custom_records"/);
      expect(update[0]).toContain('"values" = ("values" || $1::jsonb) - $2::text[]');
      expect(update[1][0]).toBe(JSON.stringify({ color: 'red' }));
      expect(update[1][1]).toEqual([]);
      expect(update[1]).toEqual(expect.arrayContaining(['rec-1', 'tenant-1', U_NEW_OWNER]));
      expect(result.values).toEqual({ serial: '123', color: 'red' });
      expect(result.ownerId).toBe(U_NEW_OWNER);
    });

    it('clears keys explicitly set to null with the jsonb - operator', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'rec-1',
        tenantId: 'tenant-1',
        objectId: 'obj-1',
        ownerId: U_ACTOR,
        values: { serial: '123', color: 'blue' },
      });
      updatedRow = { values: { serial: '123' }, owner_id: U_ACTOR };

      const result = await service.update(
        'tenant-1',
        'machinery',
        'rec-1',
        { values: { color: null } },
        { id: U_ACTOR, permissions: [PERMISSIONS.CUSTOM_RECORD_UPDATE] },
      );

      const [update] = queriesMatching(/^\s*UPDATE "custom_records"/);
      expect(update[1][0]).toBe(JSON.stringify({}));
      expect(update[1][1]).toEqual(['color']);
      expect(update[0]).not.toContain('"owner_id" =');
      expect(result.values).toEqual({ serial: '123' });
    });

    it('rejects with 409 when a unique attribute value is already used by another live record', async () => {
      mockObjectsService.getBySlug.mockResolvedValue({
        id: 'obj-1',
        slug: 'machinery',
        singularName: 'Machine',
        primaryAttributeSlug: 'serial',
        attributes: [{ slug: 'serial', name: 'Serial', type: 'text', isRequired: true, isUnique: true }],
      });
      mockRepo.findOne.mockResolvedValue({
        id: 'rec-1',
        tenantId: 'tenant-1',
        objectId: 'obj-1',
        ownerId: U_ACTOR,
        values: { serial: '123' },
      });
      mockManager.query.mockImplementation(async (sql: string) =>
        /SELECT "id" FROM "custom_records"/.test(sql) ? [{ id: 'rec-2' }] : [],
      );

      await expect(
        service.update(
          'tenant-1',
          'machinery',
          'rec-1',
          { values: { serial: 'SN-9' } },
          { id: U_ACTOR, permissions: [PERMISSIONS.CUSTOM_RECORD_UPDATE] },
        ),
      ).rejects.toThrow(ConflictException);

      const [check] = queriesMatching(/SELECT "id" FROM "custom_records"/);
      // Excludes the record being edited.
      expect(check[1]).toEqual(expect.arrayContaining(['tenant-1', 'obj-1', 'rec-1', 'serial']));
      expect(queriesMatching(/^\s*UPDATE/)).toHaveLength(0);
    });

    it('publishes record.updated domain event with before/after snapshots and diff', async () => {
      const existing = {
        id: 'rec-1',
        tenantId: 'tenant-1',
        objectId: 'obj-1',
        ownerId: U_ACTOR,
        values: { serial: '123', color: 'blue' },
      };
      mockRepo.findOne.mockResolvedValue(existing);

      await service.update(
        'tenant-1',
        'machinery',
        'rec-1',
        { values: { color: 'red' }, ownerId: U_NEW_OWNER },
        {
          id: U_ACTOR,
          permissions: [PERMISSIONS.CUSTOM_RECORD_UPDATE, PERMISSIONS.CUSTOM_RECORD_READ_ALL],
        },
      );

      expect(mockEventBus.computeChangedFields).toHaveBeenCalledWith(
        { serial: '123', color: 'blue' },
        { serial: '123', color: 'red' },
      );
      expect(mockEventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: 'tenant-1',
          eventType: 'record.updated',
          entityType: 'custom_object',
          entityName: 'machinery',
          entityId: 'rec-1',
          actorUserId: U_ACTOR,
          snapshot: {
            before: { serial: '123', color: 'blue', ownerId: U_ACTOR },
            after: { serial: '123', color: 'red', ownerId: U_NEW_OWNER },
            changedFields: ['color', 'ownerId'],
          },
        }),
        { manager: mockManager },
      );
    });
  });

  describe('delete', () => {
    it('verifies access and soft deletes record', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'rec-1',
        tenantId: 'tenant-1',
        objectId: 'obj-1',
        ownerId: U_ACTOR,
      });

      await service.delete('tenant-1', 'machinery', 'rec-1', {
        id: U_ACTOR,
        permissions: [PERMISSIONS.CUSTOM_RECORD_DELETE],
      });

      expect(mockRepo.softDelete).toHaveBeenCalledWith({ id: 'rec-1', tenantId: 'tenant-1' });
    });

    it('removes links in both directions in the same transaction as the soft delete', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'rec-1',
        tenantId: 'tenant-1',
        objectId: 'obj-1',
        ownerId: U_ACTOR,
      });

      await service.delete('tenant-1', 'machinery', 'rec-1', {
        id: U_ACTOR,
        permissions: [PERMISSIONS.CUSTOM_RECORD_DELETE],
      });

      expect(mockRepo.manager.transaction).toHaveBeenCalledTimes(1);
      const [del] = queriesMatching(/DELETE FROM "custom_record_links"/);
      expect(del[0]).toContain('"source_record_id" = $2');
      expect(del[0]).toContain(`"target_type" = 'custom_object' AND "target_record_id" = $2`);
      expect(del[1]).toEqual(['tenant-1', 'rec-1']);
    });

    it('publishes record.deleted domain event with snapshot and changed fields', async () => {
      mockRepo.findOne.mockResolvedValue({
        id: 'rec-1',
        tenantId: 'tenant-1',
        objectId: 'obj-1',
        ownerId: U_ACTOR,
        values: { serial: '123', model: 'X100' },
      });

      await service.delete('tenant-1', 'machinery', 'rec-1', {
        id: U_ACTOR,
        permissions: [PERMISSIONS.CUSTOM_RECORD_DELETE],
      });

      expect(mockRepo.softDelete).toHaveBeenCalledWith({ id: 'rec-1', tenantId: 'tenant-1' });
      expect(mockEventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: 'tenant-1',
          eventType: 'record.deleted',
          entityType: 'custom_object',
          entityName: 'machinery',
          entityId: 'rec-1',
          actorUserId: U_ACTOR,
          snapshot: {
            before: { serial: '123', model: 'X100' },
            after: null,
            changedFields: ['serial', 'model'],
          },
        }),
        { manager: mockManager },
      );
    });
  });
});

describe('RecordValidationService', () => {
  let service: RecordValidationService;

  beforeEach(() => {
    service = new RecordValidationService();
  });

  const attributes: any[] = [
    {
      id: 'attr-1',
      tenantId: 'tenant-1',
      objectId: 'obj-1',
      name: 'Serial Number',
      slug: 'serial',
      type: 'text',
      isRequired: true,
      isUnique: false,
      isSearchable: true,
      sortOrder: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    {
      id: 'attr-2',
      tenantId: 'tenant-1',
      objectId: 'obj-1',
      name: 'Hours Used',
      slug: 'hours',
      type: 'number',
      isRequired: false,
      isUnique: false,
      isSearchable: false,
      sortOrder: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];

  it('validates and returns parsed data for valid values', () => {
    const values = { serial: 'SN-10029', hours: 42 };
    const result = service.validate(attributes, values);
    expect(result).toEqual({ serial: 'SN-10029', hours: 42 });
  });

  it('throws BadRequestException when required field is missing', () => {
    const values = { hours: 42 };
    expect(() => service.validate(attributes, values)).toThrow(BadRequestException);
  });

  it('throws BadRequestException when extra undefined fields are supplied (strict mode)', () => {
    const values = { serial: 'SN-10029', unknownField: 'test' };
    expect(() => service.validate(attributes, values)).toThrow(BadRequestException);
  });
});
