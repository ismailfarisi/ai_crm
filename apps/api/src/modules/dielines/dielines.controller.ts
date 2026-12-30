import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  approveDielineSchema,
  changeDielineSchema,
  createDielineSchema,
  DIELINE_FORMATS,
  dielineCostSetupSchema,
  dielineFromQuoteLineSchema,
  PERMISSIONS,
  readDielineSchema,
  updateDielineSchema,
  type ApproveDielinePayload,
  type ChangeDielinePayload,
  type CreateDielinePayload,
  type DielineCostSetupPayload,
  type DielineFormat,
  type DielineFromQuoteLinePayload,
  type ReadDielinePayload,
  type UpdateDielinePayload,
} from '@saas/shared';
import { CurrentUser, RequirePermissions } from '@/common/decorators';
import { zodBody } from '@/common/pipes/zod-validation.pipe';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import {
  attachmentDisposition,
  UTF8_FILENAME_UPLOAD,
} from '../storage/filenames';
import type { UploadedFileLike } from '../storage/storage.types';
import { DIELINE_FILE_MAX_BYTES } from './dieline-reader.service';
import { DielinesService } from './dielines.service';

const FORMAT = Object.fromEntries(DIELINE_FORMATS.map((f) => [f, f]));

@ApiTags('dielines')
@Controller('dielines')
export class DielinesController {
  constructor(private readonly dielines: DielinesService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.DIELINE_READ)
  @ApiOperation({ summary: 'Die lines, last changed first' })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query('quoteId', new ParseUUIDPipe({ optional: true })) quoteId?: string,
  ) {
    return this.dielines.list(user, quoteId);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.DIELINE_MANAGE)
  @ApiOperation({ summary: 'Draw a described box' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodBody(createDielineSchema)) body: CreateDielinePayload,
  ) {
    return this.dielines.create(user, body.spec, body.quoteId);
  }

  @Post('read')
  @RequirePermissions(PERMISSIONS.DIELINE_MANAGE)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Read a request into a draft for each box in it' })
  @UseInterceptors(
    FileInterceptor('file', {
      ...UTF8_FILENAME_UPLOAD,
      limits: { fileSize: DIELINE_FILE_MAX_BYTES },
    }),
  )
  read(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodBody(readDielineSchema)) body: ReadDielinePayload,
    @UploadedFile() file?: UploadedFileLike,
  ) {
    return this.dielines.read(user, body, file);
  }

  @Post('from-quote-line')
  @RequirePermissions(PERMISSIONS.DIELINE_MANAGE, PERMISSIONS.QUOTE_READ)
  @ApiOperation({ summary: 'Draw the box a quote line was costed for' })
  fromQuoteLine(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodBody(dielineFromQuoteLineSchema))
    body: DielineFromQuoteLinePayload,
  ) {
    return this.dielines.fromQuoteLine(user, body.quoteId, body.lineId);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.DIELINE_READ)
  @ApiOperation({ summary: 'One die line, drawn and checked' })
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dielines.get(user, id);
  }

  @Put(':id')
  @RequirePermissions(PERMISSIONS.DIELINE_MANAGE)
  @ApiOperation({ summary: 'Save a change; it becomes a draft again' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(updateDielineSchema)) body: UpdateDielinePayload,
  ) {
    return this.dielines.update(user, id, body.spec);
  }

  @Post(':id/redraw-for-line')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.DIELINE_MANAGE, PERMISSIONS.QUOTE_READ)
  @ApiOperation({
    summary: 'Redraw it at the size a quote line has now; a draft again',
  })
  redrawForLine(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(dielineFromQuoteLineSchema))
    body: DielineFromQuoteLinePayload,
  ) {
    return this.dielines.redrawForLine(user, id, body.quoteId, body.lineId);
  }

  @Get(':id/material-cost')
  @RequirePermissions(PERMISSIONS.DIELINE_READ, PERMISSIONS.QUOTE_VIEW_COST)
  @ApiOperation({ summary: 'What its material is costed from' })
  materialCost(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dielines.materialCost(user, id);
  }

  @Put(':id/material-cost')
  @RequirePermissions(PERMISSIONS.DIELINE_MANAGE, PERMISSIONS.QUOTE_VIEW_COST)
  @ApiOperation({
    summary: 'Save the quantity, spoilage and materials it is costed with',
  })
  saveMaterialCost(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(dielineCostSetupSchema)) body: DielineCostSetupPayload,
  ) {
    return this.dielines.saveMaterialCost(user, id, body);
  }

  @Post(':id/propose')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.DIELINE_MANAGE)
  @ApiOperation({
    summary: 'Ask the AI to change the description, without saving it',
  })
  propose(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(changeDielineSchema)) body: ChangeDielinePayload,
  ) {
    return this.dielines.propose(user, id, body.change);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.DIELINE_APPROVE)
  @ApiOperation({ summary: 'Approve this revision for cutting' })
  approve(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(approveDielineSchema)) body: ApproveDielinePayload,
  ) {
    return this.dielines.approve(user, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.DIELINE_MANAGE)
  @ApiOperation({ summary: 'Delete a draft' })
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dielines.remove(user, id);
  }

  @Get(':id/file')
  @RequirePermissions(PERMISSIONS.DIELINE_READ)
  @ApiOperation({ summary: 'Download it as DXF, PDF or SVG at full size' })
  async file(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('format', new ParseEnumPipe(FORMAT)) format: DielineFormat,
    @Res({ passthrough: true }) res: Response,
    @Query('part') part?: string,
  ): Promise<StreamableFile> {
    const file = await this.dielines.file(user, id, format, part || undefined);
    res.set({
      'Content-Type': file.contentType,
      'Content-Disposition': attachmentDisposition(file.filename),
    });
    return new StreamableFile(file.body);
  }
}
