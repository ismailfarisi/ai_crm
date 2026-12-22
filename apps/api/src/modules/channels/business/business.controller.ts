import {
  Controller,
  Get,
  Header,
  Post,
  Body,
  BadRequestException,
} from '@nestjs/common';
import { z } from 'zod';
import { PERMISSIONS } from '@saas/shared';
import { CurrentUser, RequirePermissions } from '@/common/decorators';
import { zodBody } from '@/common/pipes/zod-validation.pipe';
import type { AuthenticatedUser as Actor } from '@/common/types/authenticated-user';
import { BusinessService } from './business.service';
import { cadenceSchema, planSchema } from './plan';

const id = z.string().uuid();
const action = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('ask'),
    message: z.string().trim().min(1).max(500),
  }),
  z.object({ op: z.literal('run'), plan: planSchema }),
  z.object({
    op: z.literal('save'),
    plan: planSchema,
    name: z.string().trim().max(80),
    cadence: cadenceSchema,
  }),
  z.object({
    op: z.literal('remove'),
    kind: z.enum(['routine', 'memory']),
    id,
  }),
  z.object({ op: z.literal('rate'), id, helpful: z.boolean() }),
]);
@Controller('business-agent')
@RequirePermissions(PERMISSIONS.ASSISTANT_USE)
export class BusinessController {
  constructor(private agent: BusinessService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  state(@CurrentUser() actor: Actor) {
    return this.agent.state(actor);
  }
  @Post()
  @Header('Cache-Control', 'private, no-store')
  async change(
    @CurrentUser() actor: Actor,
    @Body(zodBody(action)) body: z.infer<typeof action>,
  ) {
    switch (body.op) {
      case 'ask': {
        const text = await this.agent.command(actor, body.message, 'web');
        if (!text)
          throw new BadRequestException(
            'Try “morning briefing” or “check unread Gmail”.',
          );
        return { text };
      }
      case 'run':
        return this.agent.run(actor, body.plan, 'web');
      case 'save':
        await this.agent.save(actor, body.plan, body.name, body.cadence);
        break;
      case 'rate':
        await this.agent.rate(actor, body.id, body.helpful);
        break;
      case 'remove':
        await this.agent.remove(actor, body.kind, body.id);
    }
    return { ok: true };
  }
}
