import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  RFQ_EXTRACTION_JSON_SCHEMA,
  RFQ_EXTRACTION_SYSTEM_PROMPT,
  RFQ_INDICATIVE_QUANTITIES,
  fitParametersToTemplate,
  mapRfqItemToTemplate,
  rfqExtractionSchema,
  type ExprValue,
  type PriceBreak,
  type QuoteLineItem,
  type RfqExtraction,
  type RfqItemSpec,
} from '@saas/shared';
import { AiService } from '../ai/ai.service';
import { CostingService } from './costing.service';
import { ProductTemplate } from './entities/product-template.entity';

export type RfqLineStatus = 'priced' | 'needs_info' | 'no_template';

export interface RfqLineResult {
  spec: RfqItemSpec;
  status: RfqLineStatus;
  /** The starter the request maps to, whether or not this tenant has it. */
  templateKey: string | null;
  templateId?: string;
  /** The template's currency; prices and costs are in it. */
  currency?: string;
  /** A full quote line, costed by the engine. Only when `status` is priced. */
  item?: QuoteLineItem;
  /** What has to be answered before this line can be priced. */
  questions: string[];
  /** Choices made for the customer that someone should check. */
  assumptions: string[];
  /** When only the quantity is missing: what a few common runs would cost. */
  indicative?: PriceBreak[];
}

export interface RfqDraft {
  extraction: RfqExtraction;
  lines: RfqLineResult[];
}

/**
 * Turns a request for quotation into costed quote lines.
 *
 * The model reads the request (`extract`); the template and its parameters
 * are chosen by plain code (`mapRfqItemToTemplate`); the price comes from the
 * cost engine through `CostingService`. Nothing is priced at zero or at a
 * placeholder: a line that cannot be priced comes back with the question to
 * ask instead.
 */
@Injectable()
export class RfqCostingService {
  private readonly logger = new Logger(RfqCostingService.name);

  constructor(
    private readonly costing: CostingService,
    private readonly ai: AiService,
    @InjectRepository(ProductTemplate)
    private readonly templates: Repository<ProductTemplate>,
  ) {}

  /** Read an email or chat message into the products it asks for. Throws when no AI provider is set up. */
  async extract(
    tenantId: string,
    text: string,
    userId?: string,
  ): Promise<RfqExtraction> {
    const result = await this.ai.generateStructured<unknown>(
      'quote.rfq_extract',
      {
        system: RFQ_EXTRACTION_SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: `Request for quotation:\n"""\n${text.slice(0, 12_000)}\n"""`,
          },
        ],
        jsonSchema: RFQ_EXTRACTION_JSON_SCHEMA,
        schemaName: 'read_rfq',
        maxTokens: 2000,
      },
      { organizationId: tenantId, userId },
    );
    const parsed = rfqExtractionSchema.safeParse(result.data);
    if (!parsed.success) {
      this.logger.warn(
        `RFQ extraction returned malformed data: ${parsed.error.message}`,
      );
      return { items: [] };
    }
    return parsed.data;
  }

  /** Read a request and cost every item in it. */
  async draftFromText(
    tenantId: string,
    text: string,
    userId?: string,
  ): Promise<RfqDraft> {
    const extraction = await this.extract(tenantId, text, userId);
    const lines: RfqLineResult[] = [];
    for (const spec of extraction.items) {
      lines.push(await this.costItem(tenantId, spec));
    }
    return { extraction, lines };
  }

  /** Cost one requested item, or say what is missing. */
  async costItem(tenantId: string, spec: RfqItemSpec): Promise<RfqLineResult> {
    const mapping = mapRfqItemToTemplate(spec);
    const base = {
      spec,
      templateKey: mapping.templateKey,
      assumptions: [...mapping.assumptions],
    };

    if (!mapping.templateKey) {
      return {
        ...base,
        status: 'no_template',
        questions: mapping.missing.map((m) => m.question),
      };
    }

    const template = await this.findTemplate(tenantId, mapping.templateKey);
    if (!template) {
      return {
        ...base,
        status: 'no_template',
        questions: [
          `The "${mapping.templateKey}" costing template is not set up yet. Add it from the starter templates in the catalog, or tell me the unit price for "${spec.description}".`,
        ],
      };
    }

    const fitted = fitParametersToTemplate(
      mapping.parameters,
      template.parameters,
    );
    base.assumptions.push(...fitted.assumptions);
    const found = { templateId: template.id, currency: template.currency };

    if (mapping.missing.length > 0 || mapping.quantity === null) {
      const onlyQuantity =
        mapping.missing.length === 1 && mapping.missing[0].field === 'quantity';
      return {
        ...base,
        status: 'needs_info',
        ...found,
        questions: mapping.missing.map((m) => m.question),
        indicative: onlyQuantity
          ? await this.indicative(tenantId, template.id, fitted.parameters)
          : undefined,
      };
    }

    const resolved = await this.costing.resolveLines(tenantId, {
      lines: [
        {
          kind: 'TEMPLATE',
          templateId: template.id,
          quantity: mapping.quantity,
          parameters: fitted.parameters,
          toolingAlreadyOwned: [],
          discount: 0,
        },
      ],
    });
    const item = resolved.lines[0];
    base.assumptions.push(...resolved.warnings);
    return {
      ...base,
      status: 'priced',
      ...found,
      item: {
        ...item,
        description: `${spec.description} (${item.description})`,
      },
      questions: [],
    };
  }

  /**
   * The tenant's current template for a starter key. A starter installed
   * twice gets `key-2`, `key-3`; the plain key wins, then the oldest copy.
   */
  private async findTemplate(
    tenantId: string,
    key: string,
  ): Promise<ProductTemplate | null> {
    const current = await this.templates.find({
      where: { tenantId, isCurrent: true },
      order: { createdAt: 'ASC' },
    });
    return (
      current.find((t) => t.templateKey === key) ??
      current.find((t) => new RegExp(`^${key}-\\d+$`).test(t.templateKey)) ??
      null
    );
  }

  private async indicative(
    tenantId: string,
    templateId: string,
    parameters: Record<string, ExprValue>,
  ): Promise<PriceBreak[] | undefined> {
    try {
      const result = await this.costing.priceBreaks(tenantId, templateId, {
        parameters,
        quantities: RFQ_INDICATIVE_QUANTITIES,
        toolingAlreadyOwned: [],
      });
      return result.breaks;
    } catch (error) {
      this.logger.warn(
        `Indicative prices failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }
}
