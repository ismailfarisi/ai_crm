import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  companyQuerySchema,
  companySubscriptionSchema,
  createCompanySchema,
  ownerInviteSchema,
  suspendCompanySchema,
  type CompanyDetailDto,
  type CompanyQueryPayload,
  type CompanySubscriptionPayload,
  type CompanySummaryDto,
  type CreateCompanyPayload,
  type OwnerInviteDto,
  type OwnerInvitePayload,
  type PaginatedResult,
  type SuspendCompanyPayload,
} from '@saas/shared';
import { CurrentUser } from '@/common/decorators';
import { zodBody, zodQuery } from '@/common/pipes/zod-validation.pipe';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { PlatformAdminGuard } from './platform-admin.guard';
import { PlatformService } from './platform.service';

/**
 * Every route here crosses tenants, so the guard is on the class and there is
 * nothing in this controller for anyone else.
 */
@ApiTags('platform')
@Controller('platform/companies')
@UseGuards(PlatformAdminGuard)
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}

  @Get()
  @ApiOperation({ summary: 'Every company using Kerf' })
  list(
    @Query(zodQuery(companyQuerySchema)) query: CompanyQueryPayload,
  ): Promise<PaginatedResult<CompanySummaryDto>> {
    return this.platform.list(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One company: its people, billing and history' })
  get(@Param('id', ParseUUIDPipe) id: string): Promise<CompanyDetailDto> {
    return this.platform.get(id);
  }

  @Post()
  @ApiOperation({ summary: 'Set up a company and invite its owner' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodBody(createCompanySchema)) input: CreateCompanyPayload,
  ): Promise<OwnerInviteDto> {
    return this.platform.create(user, input);
  }

  @Post(':id/owner-invite')
  @ApiOperation({ summary: 'A new owner invite, while nobody has joined' })
  inviteOwner(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(ownerInviteSchema)) input: OwnerInvitePayload,
  ): Promise<OwnerInviteDto> {
    return this.platform.inviteOwner(user, id, input);
  }

  @Post(':id/suspend')
  @HttpCode(204)
  @ApiOperation({ summary: 'Block a company; its data is kept' })
  suspend(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    // Only the audit row keeps the reason.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    @Body(zodBody(suspendCompanySchema)) _input: SuspendCompanyPayload,
  ): Promise<void> {
    return this.platform.suspend(user, id);
  }

  @Post(':id/reactivate')
  @HttpCode(204)
  @ApiOperation({ summary: 'Lift a suspension' })
  reactivate(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.platform.reactivate(id);
  }

  @Put(':id/subscription')
  @HttpCode(204)
  @ApiOperation({ summary: 'Set a trial or a plan by hand' })
  setSubscription(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(companySubscriptionSchema)) input: CompanySubscriptionPayload,
  ): Promise<void> {
    return this.platform.setSubscription(id, input);
  }
}
