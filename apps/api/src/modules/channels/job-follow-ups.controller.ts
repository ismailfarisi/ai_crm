import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  editJobFollowUpSchema,
  PERMISSIONS,
  type EditJobFollowUpPayload,
  type JobFollowUpDto,
  type JobFollowUpsDto,
} from '@saas/shared';
import { CurrentUser, RequirePermissions } from '@/common/decorators';
import { zodBody } from '@/common/pipes/zod-validation.pipe';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { JobFollowUpService } from './services/job-follow-up.service';

/** What the AI plans to ask staff about their jobs, for people to steer. */
@ApiTags('production')
@ApiBearerAuth()
@Controller('job-follow-ups')
export class JobFollowUpsController {
  constructor(private readonly followUps: JobFollowUpService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.WORK_ORDER_READ)
  @ApiOperation({ summary: 'Planned, open and recent questions about jobs' })
  list(@CurrentUser() user: AuthenticatedUser): Promise<JobFollowUpsDto> {
    return this.followUps.list(user.organizationId);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.WORK_ORDER_UPDATE)
  @ApiOperation({ summary: 'Rewrite a planned question or move its time' })
  edit(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(editJobFollowUpSchema)) body: EditJobFollowUpPayload,
  ): Promise<JobFollowUpDto> {
    return this.followUps.edit(user.organizationId, id, body);
  }

  @Post(':id/skip')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.WORK_ORDER_UPDATE)
  @ApiOperation({ summary: 'Do not ask a planned question' })
  skip(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<JobFollowUpDto> {
    return this.followUps.skip(user.organizationId, id, user.id);
  }

  @Post(':id/ask')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.WORK_ORDER_UPDATE)
  @ApiOperation({ summary: 'Ask a planned question at once' })
  ask(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<JobFollowUpDto> {
    return this.followUps.askNow(user.organizationId, id);
  }
}
