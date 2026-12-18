import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Patch,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  PERMISSIONS,
  priceBoughtInPart,
  updateQuotingPlaybookSchema,
  type BoughtInPrice,
  type QuotingPlaybook,
  type UpdateQuotingPlaybookPayload,
} from '@saas/shared';
import { CurrentUser, RequirePermissions } from '@/common/decorators';
import { zodBody, zodQuery } from '@/common/pipes/zod-validation.pipe';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { QuotingPlaybookService } from './quoting-playbook.service';

const canSeeCost = (user: AuthenticatedUser) =>
  (user.permissions ?? []).includes(PERMISSIONS.QUOTE_VIEW_COST);

const boughtInQuerySchema = z.object({
  quantity: z.coerce.number().int().positive().max(1_000_000).default(100),
});

@ApiTags('catalog')
@Controller()
export class QuotingPlaybookController {
  constructor(private readonly playbook: QuotingPlaybookService) {}

  @Get('catalog/quoting-playbook')
  @RequirePermissions(PERMISSIONS.CATALOG_READ)
  @ApiOperation({
    summary: 'Get the shop’s quoting playbook',
    description:
      'House rules, past prices, reply terms, bought-in parts and inbox addresses. Part costs and past prices are left out without permission to see costs.',
  })
  async get(@CurrentUser() user: AuthenticatedUser): Promise<QuotingPlaybook> {
    const playbook = await this.playbook.get(user.organizationId);
    return canSeeCost(user)
      ? playbook
      : { ...playbook, boughtInParts: [], benchmarks: [] };
  }

  @Patch('catalog/quoting-playbook')
  @RequirePermissions(PERMISSIONS.CATALOG_MANAGE)
  @ApiOperation({
    summary: 'Update the quoting playbook',
    description: 'Each section sent replaces that section whole.',
  })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodBody(updateQuotingPlaybookSchema))
    dto: UpdateQuotingPlaybookPayload,
  ): Promise<QuotingPlaybook> {
    if (
      (dto.boughtInParts !== undefined || dto.benchmarks !== undefined) &&
      !canSeeCost(user)
    ) {
      throw new ForbiddenException(
        'Changing part costs or past prices needs permission to see costs',
      );
    }
    return this.playbook.update(user.organizationId, dto);
  }

  @Get('catalog/bought-in-parts')
  @RequirePermissions(PERMISSIONS.CATALOG_READ, PERMISSIONS.QUOTE_VIEW_COST)
  @ApiOperation({
    summary: 'Price the bought-in parts list at a quantity',
    description:
      'Each part at the price tier the quantity falls in, with its setup spread over the order.',
  })
  async boughtInParts(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(boughtInQuerySchema))
    query: z.output<typeof boughtInQuerySchema>,
  ): Promise<BoughtInPrice[]> {
    const { boughtInParts } = await this.playbook.get(user.organizationId);
    return boughtInParts.map((part) => priceBoughtInPart(part, query.quantity));
  }
}
