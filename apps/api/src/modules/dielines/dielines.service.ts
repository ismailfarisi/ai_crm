import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository, type FindOptionsWhere } from 'typeorm';
import {
  buildDieline,
  dielineDxf,
  dielineFilename,
  dielinePdf,
  dielineSpecFromCosting,
  dielineSvg,
  PERMISSIONS,
  statedSizes,
  type ApproveDielinePayload,
  type DielineDrawing,
  type DielineDto,
  type DielineFormat,
  type DielineListItemDto,
  type DielineProposalDto,
  type DielineSource,
  type DielineSpec,
  type ReadDielinePayload,
} from '@saas/shared';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import {
  allocateNextSequence,
  formatTenantSequenceNumber,
} from '../../database/tenant-sequence.util';
import { AuditService } from '../audit/audit.service';
import { ProductTemplate } from '../catalog/entities/product-template.entity';
import { Quote } from '../quotes/entities/quote.entity';
import type { UploadedFileLike } from '../storage/storage.types';
import {
  DIELINE_PROMPT_VERSION,
  DielineReaderService,
} from './dieline-reader.service';
import { Dieline } from './entities/dieline.entity';

/** The most recent ones the list shows. */
const LIST_LIMIT = 200;

const CONTENT_TYPES: Record<DielineFormat, string> = {
  dxf: 'application/dxf',
  pdf: 'application/pdf',
  svg: 'image/svg+xml',
};

/**
 * Die lines: described by a person, by the AI from a request, or by a costed
 * quote line, and drawn by plain code every time.
 *
 * Nothing here sends a file anywhere. Every file says DRAFT until a person
 * with the right to do so approves that exact revision, and any change after
 * that makes it a draft again.
 */
@Injectable()
export class DielinesService {
  constructor(
    @InjectRepository(Dieline) private readonly dielines: Repository<Dieline>,
    @InjectRepository(Quote) private readonly quotes: Repository<Quote>,
    @InjectRepository(ProductTemplate)
    private readonly templates: Repository<ProductTemplate>,
    private readonly reader: DielineReaderService,
    private readonly audit: AuditService,
  ) {}

  async list(
    user: AuthenticatedUser,
    quoteId?: string,
  ): Promise<DielineListItemDto[]> {
    const where: FindOptionsWhere<Dieline> = { tenantId: user.organizationId };
    if (quoteId) where.quoteId = quoteId;
    const rows = await this.dielines.find({
      where,
      order: { updatedAt: 'DESC' },
      take: LIST_LIMIT,
    });
    const numbers = await this.quoteNumbers(user, rows);
    return rows.map((row) => listItem(row, numbers));
  }

  async get(user: AuthenticatedUser, id: string): Promise<DielineDto> {
    return this.toDto(user, await this.find(user.organizationId, id, true));
  }

  /** Read a request into one draft for each box it asks for. */
  async read(
    user: AuthenticatedUser,
    payload: ReadDielinePayload,
    file?: UploadedFileLike,
  ): Promise<DielineListItemDto[]> {
    const quoteId = await this.checkQuote(user, payload.quoteId);
    const { boxes, model } = await this.reader.read(
      { organizationId: user.organizationId, userId: user.id },
      payload.request,
      file,
    );
    const rows: Dieline[] = [];
    for (const box of boxes) {
      const row = await this.insert(user, box.spec, 'REQUEST', {
        quoteId,
        model,
        request: payload.request || null,
        notCovered: box.notCovered,
        unconfirmedSizes: box.unconfirmedSizes,
      });
      rows.push(row);
      // The route makes several records, so the trail is written for each.
      await this.audit.record({
        tenantId: user.organizationId,
        actorId: user.id,
        actorName: nameOf(user),
        action: 'dieline.create',
        subjectType: 'DIELINE',
        subjectId: row.id,
        summary: `${row.number} ${row.title}`,
        before: null,
        after: { number: row.number, title: row.title, spec: row.spec },
        origin: 'AI_DRAFTED',
        channel: 'WEB',
        model,
        promptVersion: DIELINE_PROMPT_VERSION,
      });
    }
    const numbers = await this.quoteNumbers(user, rows);
    return rows.map((row) => listItem(row, numbers));
  }

  async create(
    user: AuthenticatedUser,
    spec: DielineSpec,
    quote?: string | null,
  ): Promise<DielineDto> {
    const quoteId = await this.checkQuote(user, quote);
    return this.toDto(
      user,
      await this.insert(user, spec, 'MANUAL', { quoteId }),
    );
  }

  /** The die line of a costed line, from the parameters that priced it. */
  async fromQuoteLine(
    user: AuthenticatedUser,
    quoteId: string,
    lineId: string,
  ): Promise<DielineDto> {
    const quote = await this.quotes.findOne({
      where: { id: quoteId, tenantId: user.organizationId },
    });
    const line = quote?.items?.find((item) => item.id === lineId);
    if (!quote || !line) {
      throw new NotFoundException('That quote line does not exist any more.');
    }
    const template = line.templateId
      ? await this.templates.findOne({
          where: { id: line.templateId, tenantId: user.organizationId },
        })
      : null;
    const spec =
      template && line.parameters
        ? dielineSpecFromCosting(
            template.templateKey,
            line.parameters,
            line.description || template.name,
          )
        : null;
    if (!spec) {
      throw new UnprocessableEntityException(
        'This line has no box to draw. Only lines costed from a box, bag, carton or card template have one.',
      );
    }
    return this.toDto(
      user,
      await this.insert(user, spec, 'QUOTE', { quoteId }),
    );
  }

  /** Save a changed description. It is a draft again, whatever it was. */
  async update(
    user: AuthenticatedUser,
    id: string,
    spec: DielineSpec,
  ): Promise<DielineDto> {
    const row = await this.find(user.organizationId, id);
    const still = new Set(statedSizes(spec).map((size) => size.words));
    Object.assign(row, {
      ...summary(spec),
      spec,
      revision: row.revision + 1,
      status: 'DRAFT',
      // A size somebody typed is confirmed by typing it.
      unconfirmedSizes: row.unconfirmedSizes.filter((s) => still.has(s)),
      approvedDrawing: null,
      approvedById: null,
      approvedByName: null,
      approvedAt: null,
    });
    return this.toDto(user, await this.dielines.save(row));
  }

  /** Ask the AI for a change. It comes back to be looked at; saving it is a separate step. */
  async propose(
    user: AuthenticatedUser,
    id: string,
    change: string,
  ): Promise<DielineProposalDto> {
    const row = await this.find(user.organizationId, id);
    const { reading } = await this.reader.change(
      { organizationId: user.organizationId, userId: user.id },
      row.spec,
      change,
    );
    return { spec: reading.spec, notCovered: reading.not_covered };
  }

  async approve(
    user: AuthenticatedUser,
    id: string,
    payload: ApproveDielinePayload,
  ): Promise<DielineDto> {
    const row = await this.find(user.organizationId, id);
    if (row.status === 'APPROVED') {
      throw new ConflictException('This die line is already approved.');
    }
    if (row.revision !== payload.revision) {
      throw new ConflictException(
        'This die line has changed since you opened it. Look at the new version before approving it.',
      );
    }
    const drawing = buildDieline(row.spec);
    if (!drawing.ok) {
      throw new UnprocessableEntityException(
        `This cannot be approved yet: ${drawing.checks.find((c) => c.status === 'fail')?.message ?? 'a check failed.'}`,
      );
    }
    if (row.unconfirmedSizes.length && !payload.sizesConfirmed) {
      throw new BadRequestException(
        `Confirm the sizes first: ${row.unconfirmedSizes.join(', ')}.`,
      );
    }
    // Only this revision, so an edit saved meanwhile is never approved by mistake.
    const done = await this.dielines.update(
      {
        id: row.id,
        tenantId: user.organizationId,
        revision: payload.revision,
        status: 'DRAFT',
      },
      {
        status: 'APPROVED',
        ready: true,
        unconfirmedSizes: [],
        approvedDrawing: drawing,
        approvedById: user.id,
        approvedByName: nameOf(user),
        approvedAt: new Date(),
      },
    );
    if (!done.affected) {
      throw new ConflictException(
        'This die line has changed since you opened it. Look at the new version before approving it.',
      );
    }
    return this.get(user, id);
  }

  async remove(user: AuthenticatedUser, id: string): Promise<void> {
    const row = await this.find(user.organizationId, id);
    if (row.status === 'APPROVED') {
      throw new ConflictException(
        'An approved die line is kept, because something may have been cut from it.',
      );
    }
    await this.dielines.delete({ id: row.id, tenantId: user.organizationId });
  }

  async file(
    user: AuthenticatedUser,
    id: string,
    format: DielineFormat,
    part?: string,
  ): Promise<{ body: Buffer; filename: string; contentType: string }> {
    const row = await this.find(user.organizationId, id, true);
    const drawing = drawingOf(row);
    if (!drawing.parts.length) {
      throw new UnprocessableEntityException(
        drawing.checks.find((c) => c.status === 'fail')?.message ??
          'There is nothing to draw yet.',
      );
    }
    if (part && !drawing.parts.some((p) => p.id === part)) {
      throw new NotFoundException('That piece is not on this die line.');
    }
    const state = row.status === 'APPROVED' ? 'approved' : 'draft';
    // The number goes on the drawing, so a printout can be traced back.
    const named = {
      ...drawing,
      title: `${row.number} r${row.revision} ${row.title}`,
    };
    const body =
      format === 'dxf'
        ? Buffer.from(dielineDxf(named, state, part), 'ascii')
        : format === 'pdf'
          ? Buffer.from(dielinePdf(named, state, part))
          : Buffer.from(dielineSvg(named, {}, part), 'utf8');
    return {
      body,
      filename: dielineFilename(row, format),
      contentType: CONTENT_TYPES[format],
    };
  }

  private async insert(
    user: AuthenticatedUser,
    spec: DielineSpec,
    source: DielineSource,
    extra: Partial<Dieline>,
  ): Promise<Dieline> {
    const manager = this.dielines.manager;
    const number = await formatTenantSequenceNumber(
      manager,
      user.organizationId,
      'dieline_number',
      'DL',
      await allocateNextSequence(
        manager,
        user.organizationId,
        'dieline_number',
      ),
    );
    return this.dielines.save(
      this.dielines.create({
        notCovered: [],
        unconfirmedSizes: [],
        ...extra,
        ...summary(spec),
        tenantId: user.organizationId,
        createdById: user.id,
        number,
        spec,
        source,
        status: 'DRAFT',
        revision: 1,
      }),
    );
  }

  private async find(
    tenantId: string,
    id: string,
    withApproved = false,
  ): Promise<Dieline> {
    const row = await this.dielines.findOne({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('That die line does not exist.');
    if (withApproved && row.status === 'APPROVED') {
      const kept = await this.dielines.findOne({
        where: { id, tenantId },
        select: { id: true, approvedDrawing: true },
      });
      row.approvedDrawing = kept?.approvedDrawing;
    }
    return row;
  }

  private async checkQuote(
    user: AuthenticatedUser,
    quoteId: string | null | undefined,
  ): Promise<string | null> {
    if (!quoteId) return null;
    const known =
      user.permissions.includes(PERMISSIONS.QUOTE_READ) &&
      (await this.quotes.exists({
        where: { id: quoteId, tenantId: user.organizationId },
      }));
    if (!known) throw new NotFoundException('That quote does not exist.');
    return quoteId;
  }

  private async quoteNumbers(
    user: AuthenticatedUser,
    rows: Dieline[],
  ): Promise<Map<string, string | null>> {
    const ids = [...new Set(rows.flatMap((r) => r.quoteId ?? []))];
    if (!ids.length || !user.permissions.includes(PERMISSIONS.QUOTE_READ)) {
      return new Map();
    }
    const quotes = await this.quotes.find({
      where: { id: In(ids), tenantId: user.organizationId },
      select: { id: true, quoteNumber: true },
    });
    return new Map(quotes.map((q) => [q.id, q.quoteNumber]));
  }

  private async toDto(
    user: AuthenticatedUser,
    row: Dieline,
  ): Promise<DielineDto> {
    return {
      ...listItem(row, await this.quoteNumbers(user, [row])),
      revision: row.revision,
      spec: row.spec,
      drawing: drawingOf(row),
      request: row.request ?? null,
      notCovered: row.notCovered,
      unconfirmedSizes: row.unconfirmedSizes,
      approvedBy: row.approvedByName ?? null,
      approvedAt: row.approvedAt?.toISOString() ?? null,
    };
  }
}

/** The drawing that was approved, or what the description draws today. */
const drawingOf = (row: Dieline): DielineDrawing =>
  (row.status === 'APPROVED' ? row.approvedDrawing : null) ??
  buildDieline(row.spec);

const summary = (spec: DielineSpec) => {
  const drawing = buildDieline(spec);
  return {
    title: spec.title,
    style: spec.style,
    sizeLabel: drawing.sizeLabel.slice(0, 80),
    ready: drawing.ok,
  };
};

const listItem = (
  row: Dieline,
  quotes: Map<string, string | null>,
): DielineListItemDto => ({
  id: row.id,
  number: row.number,
  title: row.title,
  style: row.style,
  status: row.status,
  source: row.source,
  sizeLabel: row.sizeLabel,
  ready: row.ready,
  // Without the right to see the quote, there is nothing to link to.
  quoteId: row.quoteId && quotes.has(row.quoteId) ? row.quoteId : null,
  quoteNumber: (row.quoteId && quotes.get(row.quoteId)) || null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const nameOf = (user: AuthenticatedUser): string =>
  [user.firstName, user.lastName].filter(Boolean).join(' ').trim() ||
  user.email;
