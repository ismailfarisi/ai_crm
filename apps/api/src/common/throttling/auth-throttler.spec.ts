import { Controller, Get, type INestApplication } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Throttle, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { CredentialRoute } from '@/common/decorators';
import { AUTH_THROTTLER, skipAuthThrottler } from './auth-throttler';

@Controller('probe')
class ProbeController {
  /** Like the public quote and payment links: its own small `auth` limit. */
  @Throttle({ [AUTH_THROTTLER]: { limit: 2, ttl: 60_000 } })
  @Get('declared')
  declared() {
    return { ok: true };
  }

  @CredentialRoute()
  @Get('credential')
  credential() {
    return { ok: true };
  }

  @Get('ordinary')
  ordinary() {
    return { ok: true };
  }
}

/**
 * The throttler set up the way app.module.ts sets it up, with a generous
 * default and the configured login limit on `auth`.
 */
describe('auth throttler', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRootAsync({
          inject: [Reflector],
          useFactory: (reflector: Reflector) => ({
            throttlers: [
              { name: 'default', ttl: 60_000, limit: 1000 },
              {
                name: AUTH_THROTTLER,
                ttl: 60_000,
                limit: 3,
                skipIf: skipAuthThrottler(reflector),
              },
            ],
          }),
        }),
      ],
      controllers: [ProbeController],
      providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const hit = (path: string) => request(app.getHttpServer()).get(path);

  it('applies a limit a route declares with @Throttle({ auth })', async () => {
    await hit('/probe/declared').expect(200);
    await hit('/probe/declared').expect(200);
    await hit('/probe/declared').expect(429);
  });

  it('applies the configured login limit to credential routes', async () => {
    for (let i = 0; i < 3; i += 1) {
      await hit('/probe/credential').expect(200);
    }
    await hit('/probe/credential').expect(429);
  });

  it('leaves other routes on the default limit', async () => {
    for (let i = 0; i < 10; i += 1) {
      await hit('/probe/ordinary').expect(200);
    }
  });
});
