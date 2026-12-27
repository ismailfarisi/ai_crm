import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  E_INVOICE_DOCUMENT_TYPES,
  eInvoiceSettingsSchema,
  eInvoiceStatusSchema,
  PERMISSIONS,
  prepareEInvoiceSchema,
  type EInvoiceDocumentType,
  type EInvoiceSettingsPayload,
  type EInvoiceStatusPayload,
  type PrepareEInvoicePayload,
} from '@saas/shared';
import { CurrentUser, RequirePermissions } from '@/common/decorators';
import { zodBody } from '@/common/pipes/zod-validation.pipe';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { EInvoicesService } from './e-invoices.service';

const DOCUMENT_TYPE = Object.fromEntries(
  E_INVOICE_DOCUMENT_TYPES.map((t) => [t, t]),
);

@ApiTags('e-invoices')
@Controller('e-invoices')
export class EInvoicesController {
  constructor(private readonly eInvoices: EInvoicesService) {}

  @Get('settings')
  @RequirePermissions(PERMISSIONS.INVOICE_READ)
  @ApiOperation({ summary: 'How this company e-invoices, or null' })
  settings(@CurrentUser() user: AuthenticatedUser) {
    return this.eInvoices.getSettings(user.organizationId);
  }

  @Put('settings')
  @RequirePermissions(PERMISSIONS.TAX_MANAGE)
  @ApiOperation({ summary: 'Set how this company e-invoices' })
  saveSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodBody(eInvoiceSettingsSchema)) body: EInvoiceSettingsPayload,
  ) {
    return this.eInvoices.saveSettings(user.organizationId, body);
  }

  @Get()
  @RequirePermissions(PERMISSIONS.INVOICE_READ)
  @ApiOperation({
    summary: 'Documents issued since the start date, and where each stands',
  })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.eInvoices.list(
      user.organizationId,
      E_INVOICE_DOCUMENT_TYPES.filter((type) => canSee(user, type)),
    );
  }

  @Get('document')
  @RequirePermissions(PERMISSIONS.INVOICE_READ)
  @ApiOperation({ summary: "One document's e-invoice, or what it needs" })
  state(
    @CurrentUser() user: AuthenticatedUser,
    @Query('type', new ParseEnumPipe(DOCUMENT_TYPE)) type: EInvoiceDocumentType,
    @Query('id', ParseUUIDPipe) id: string,
  ) {
    assertCanSee(user, type);
    return this.eInvoices.state(user.organizationId, type, id);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.INVOICE_MANAGE)
  @ApiOperation({ summary: 'Make the e-invoice file for a document' })
  prepare(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodBody(prepareEInvoiceSchema)) body: PrepareEInvoicePayload,
  ) {
    assertCanSee(user, body.documentType);
    return this.eInvoices.prepare(user.organizationId, user.id, body);
  }

  @Get(':id/xml')
  @RequirePermissions(PERMISSIONS.INVOICE_READ)
  @Header('Content-Type', 'application/xml')
  @ApiOperation({ summary: 'Download the PINT AE file' })
  async xml(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    await this.assertCanSeeRecord(user, id);
    const file = await this.eInvoices.xml(user.organizationId, id);
    res.set('Content-Disposition', `attachment; filename="${file.filename}"`);
    return new StreamableFile(Buffer.from(file.xml, 'utf8'));
  }

  @Post(':id/status')
  @RequirePermissions(PERMISSIONS.INVOICE_MANAGE)
  @ApiOperation({ summary: 'Record what the service provider said' })
  async setStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(eInvoiceStatusSchema)) body: EInvoiceStatusPayload,
  ) {
    await this.assertCanSeeRecord(user, id);
    return this.eInvoices.setStatus(user.organizationId, id, body);
  }

  private async assertCanSeeRecord(user: AuthenticatedUser, id: string) {
    const { documentType } = await this.eInvoices.findOne(
      user.organizationId,
      id,
    );
    assertCanSee(user, documentType);
  }
}

/** An e-invoice shows no more than the document it was made from. */
const canSee = (user: AuthenticatedUser, type: EInvoiceDocumentType) =>
  type === 'INVOICE' || user.permissions.includes(PERMISSIONS.CREDIT_NOTE_READ);

function assertCanSee(user: AuthenticatedUser, type: EInvoiceDocumentType) {
  if (!canSee(user, type)) {
    throw new ForbiddenException('You cannot view credit notes');
  }
}
