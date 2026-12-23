import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Repository } from 'typeorm';
import { RefreshToken } from './entities/refresh-token.entity';
import { TokensService, parseDuration } from './tokens.service';

const ACCESS_SECRET = 'a'.repeat(32);
const REFRESH_SECRET = 'b'.repeat(32);

const configStub = {
  get: jest.fn((key: string) => {
    if (key === 'jwt.accessSecret') return ACCESS_SECRET;
    if (key === 'jwt.refreshSecret') return REFRESH_SECRET;
    if (key === 'jwt.accessTtl') return '15m';
    if (key === 'jwt.refreshTtl') return '7d';
    return undefined;
  }),
} as unknown as ConfigService;

const user = {
  id: '11111111-1111-1111-1111-111111111111',
  tenantId: '22222222-2222-2222-2222-222222222222',
  email: 'user@example.com',
  isActive: true,
  credentialsChangedAt: new Date('2026-01-01T00:00:00Z'),
} as never;

function makeService(overrides: Partial<Record<'repo' | 'jwt', unknown>> = {}) {
  const repo = (overrides.repo ?? {
    findOne: jest.fn().mockResolvedValue(null),
    save: jest.fn(async (token) => token),
    create: jest.fn((token) => token),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    delete: jest.fn().mockResolvedValue({ affected: 3 }),
  }) as unknown as Repository<RefreshToken>;

  const jwt = (overrides.jwt ?? {
    signAsync: jest.fn(
      async (payload, options) => `jwt.${(options?.expiresIn ?? 0) as number}`,
    ),
    verifyAsync: jest
      .fn()
      .mockResolvedValue({ sub: user.id, org: user.tenantId }),
  }) as unknown as JwtService;

  return { service: new TokensService(repo, jwt, configStub), repo, jwt };
}

describe('TokensService', () => {
  describe('parseDuration', () => {
    it('parses seconds, minutes, hours and days', () => {
      expect(parseDuration('900')).toBe(900);
      expect(parseDuration('15m')).toBe(900);
      expect(parseDuration('24h')).toBe(86400);
      expect(parseDuration('7d')).toBe(604800);
    });

    it('throws on garbage', () => {
      expect(() => parseDuration('forever')).toThrow(/Invalid duration/);
    });
  });

  describe('issue', () => {
    it('mints access + refresh tokens and stores a hashed refresh token', async () => {
      const { service, repo } = makeService();
      const tokens = await service.issue(user);

      expect(tokens.accessToken).toBeTruthy();
      expect(tokens.refreshToken).toBeTruthy();
      expect(tokens.accessExpiresIn).toBe(900);
      expect(tokens.refreshExpiresIn).toBe(604800);

      expect(repo.save).toHaveBeenCalled();
      const saved = (repo.save as jest.Mock).mock.calls[0][0];
      // The raw token must never be persisted — only its sha256 hex digest.
      expect(saved.tokenHash).toHaveLength(64);
      expect(saved.tokenHash).not.toBe(tokens.refreshToken);
    });
  });

  describe('rotate', () => {
    const FAMILY = '33333333-3333-3333-3333-333333333333';

    /**
     * A refresh_tokens table of one row. Reads return a copy, as a database
     * would; the conditional UPDATE is atomic, as it is in Postgres.
     */
    function fakeTable(row: {
      revokedAt: Date | null;
      expiresAt: Date;
    }) {
      const stored = { tokenHash: 'any', familyId: FAMILY, ...row };
      const tick = () => new Promise((resolve) => setImmediate(resolve));
      const builder = {
        update: () => builder,
        set: () => builder,
        where: () => builder,
        andWhere: () => builder,
        returning: () => builder,
        execute: jest.fn(async () => {
          await tick();
          if (stored.revokedAt || stored.expiresAt.getTime() <= Date.now()) {
            return { affected: 0, raw: [] };
          }
          stored.revokedAt = new Date();
          return { affected: 1, raw: [{ familyId: stored.familyId }] };
        }),
      };
      const repo = {
        createQueryBuilder: jest.fn(() => builder),
        findOne: jest.fn(async () => {
          await tick();
          return { ...stored };
        }),
        save: jest.fn(async (token) => {
          await tick();
          if (token.tokenHash === stored.tokenHash) {
            stored.revokedAt = token.revokedAt;
          }
          return token;
        }),
        create: jest.fn((token) => ({ ...token, tokenHash: 'minted' })),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
      };
      return { stored, repo: repo as unknown as Repository<RefreshToken>, raw: repo };
    }

    it('revokes the presented token, mints a new one in the same family', async () => {
      const { stored, repo, raw } = fakeTable({
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
      const { service } = makeService({ repo });

      const loadUser = jest.fn().mockResolvedValue(user);
      const { tokens } = await service.rotate('presented-token', loadUser);

      expect(stored.revokedAt).not.toBeNull();
      expect(tokens.refreshToken).toBeTruthy();
      expect(raw.create).toHaveBeenCalledWith(
        expect.objectContaining({ familyId: FAMILY }),
      );
    });

    it('lets only one of two concurrent refreshes with the same token through', async () => {
      const { repo, raw } = fakeTable({
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
      const { service } = makeService({ repo });
      const loadUser = jest.fn().mockResolvedValue(user);

      const results = await Promise.allSettled([
        service.rotate('presented-token', loadUser),
        service.rotate('presented-token', loadUser),
      ]);

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((r) => r.status === 'rejected');
      expect((rejected as PromiseRejectedResult).reason).toBeInstanceOf(
        UnauthorizedException,
      );
      // The loser is treated as reuse: the whole family goes.
      const [where] = raw.update.mock.calls[0];
      expect(where.familyId).toBe(FAMILY);
    });

    it('revokes the whole family when a revoked token is replayed', async () => {
      const { repo, raw } = fakeTable({
        revokedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      });
      const { service } = makeService({ repo });

      await expect(
        service.rotate('presented-token', jest.fn()),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      const [where, set] = raw.update.mock.calls[0];
      expect(where.familyId).toBe(FAMILY);
      // The `revokedAt: IsNull()` condition arrives as a FindOperator.
      expect(where.revokedAt).toBeInstanceOf(Object);
      expect(set.revokedAt).toBeInstanceOf(Date);
    });

    it('rejects an expired token without revoking the family', async () => {
      const { repo, raw } = fakeTable({
        revokedAt: null,
        expiresAt: new Date(Date.now() - 1000),
      });
      const { service } = makeService({ repo });

      await expect(
        service.rotate('presented-token', jest.fn()),
      ).rejects.toThrow(/expired/);
      expect(raw.update).not.toHaveBeenCalled();
    });
  });

  describe('purgeExpired', () => {
    it('deletes only rows that have expired', async () => {
      const { service, repo } = makeService();
      const purged = await service.purgeExpired();

      expect(purged).toBe(3);
      const [where] = (repo.delete as jest.Mock).mock.calls[0];
      // `expiresAt: LessThan(now)` arrives as a FindOperator holding a Date.
      expect(where.expiresAt).toBeInstanceOf(Object);
      expect(where.expiresAt._value).toBeInstanceOf(Date);
    });
  });
});
