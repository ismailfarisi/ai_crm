import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PERMISSIONS, type QuoteSuggestion } from '@saas/shared';
import { CurrentUser, RequirePermissions } from '@/common/decorators';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { Quote, QuoteCreatedBy, QuoteStatus } from './entities/quote.entity';
import { suggestCorrections, type Source } from './quote-corrections';

@Controller('quotes')
export class QuoteCorrectionsController {
  constructor(
    @InjectRepository(Quote) private readonly quotes: Repository<Quote>,
  ) {}
  @Get(':id/corrections')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions(PERMISSIONS.QUOTE_READ, PERMISSIONS.QUOTE_UPDATE)
  async suggestions(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<QuoteSuggestion[]> {
    const tenantId = user.organizationId;
    const quote = await this.quotes.findOneBy({ id, tenantId });
    if (!quote) throw new NotFoundException('Quote not found');
    if (
      quote.createdBy !== QuoteCreatedBy.AI ||
      quote.status !== QuoteStatus.DRAFT ||
      quote.supersededAt ||
      quote.acceptedAt ||
      (!quote.customerId && !quote.customerEmail?.trim())
    )
      return [];
    const rows = await this.quotes.query<Source[]>(
      `
 SELECT id,quote_number AS "quoteNumber",items,currency,customer_id AS "customerId",
 customer_email AS "customerEmail",ai_corrections AS "aiCorrections"
 FROM quotes WHERE tenant_id=$1 AND id<>$2 AND currency=$3 AND "createdBy"='AI'
 AND status='APPROVED' AND superseded_at IS NULL AND ai_corrections IS NOT NULL
 AND (customer_id=$4::uuid OR ($4::uuid IS NULL AND customer_id IS NULL AND lower(trim(customer_email))=$5))
 ORDER BY updated_at DESC,id LIMIT 100`,
      [
        tenantId,
        id,
        quote.currency,
        quote.customerId,
        quote.customerEmail?.trim().toLowerCase() ?? null,
      ],
    );
    return suggestCorrections(quote, rows);
  }
}
