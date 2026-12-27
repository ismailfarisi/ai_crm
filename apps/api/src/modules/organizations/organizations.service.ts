import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  DEFAULT_WORK_WEEK,
  LOGO_CONTENT_TYPES,
  LOGO_MAX_BYTES,
  assertUaeTrn,
  isUaeVatMode,
  isValidTrn,
} from '@saas/shared';
import type {
  OrganizationProfileDto,
  UpdateOrganizationPayload,
} from '@saas/shared';
import {
  seedUaeStarterCodes,
  uaeBaseCurrencyProblem,
} from '../tax/uae-starter-codes';
import { syncHeadOffice } from './branches.service';
import { Organization } from './entities/organization.entity';

/**
 * Reads and edits the tenant's own record.
 *
 * There was no service here at all: the entity existed, `org:read` and
 * `org:update` were granted to every owner, and nothing implemented them.
 */
@Injectable()
export class OrganizationsService {
  constructor(
    @InjectRepository(Organization)
    private readonly organizations: Repository<Organization>,
  ) {}

  async findById(tenantId: string): Promise<Organization> {
    const organization = await this.organizations.findOne({
      where: { id: tenantId },
    });
    if (!organization) {
      throw new NotFoundException('Organization not found');
    }
    return organization;
  }

  async get(tenantId: string): Promise<OrganizationProfileDto> {
    return OrganizationsService.toDto(await this.findById(tenantId));
  }

  async update(
    tenantId: string,
    dto: UpdateOrganizationPayload,
  ): Promise<OrganizationProfileDto> {
    const organization = await this.findById(tenantId);
    const wasUaeVatMode = isUaeVatMode(organization);
    const before = { country: organization.country, taxId: organization.taxId };
    const previousAddress = {
      addressLine1: organization.addressLine1,
      addressLine2: organization.addressLine2,
      city: organization.city,
    };

    // The schema has already normalised blanks to null and upper-cased the
    // country, so an explicit null here is a deliberate clear, and a key the
    // patch left out (undefined) leaves the field alone. `name` is the one
    // field that cannot be cleared.
    for (const [key, value] of Object.entries(dto)) {
      if (value === undefined) continue;
      if (key === 'name' && (value == null || value === '')) continue;
      (organization as unknown as Record<string, unknown>)[key] = value;
    }

    // The schema checks a TRN only when the patch carries the country too; a
    // patch of the TRN alone is checked here against the stored country.
    if (organization.taxId !== before.taxId) {
      try {
        organization.taxId = assertUaeTrn(
          organization.country,
          organization.taxId,
        );
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
    }

    // A UAE business with a TRN must report in dirhams. Refused here rather
    // than left as a quiet "not in UAE VAT mode", because the base currency
    // cannot be changed later once anything is posted. Only when this patch
    // sets the country or TRN: a tenant already in that state can still edit
    // the rest of its profile.
    const touchesRegistration =
      organization.country !== before.country ||
      organization.taxId !== before.taxId;
    if (
      touchesRegistration &&
      organization.country === 'AE' &&
      isValidTrn(organization.taxId) &&
      organization.baseCurrency !== 'AED'
    ) {
      throw new BadRequestException(
        uaeBaseCurrencyProblem(organization.baseCurrency),
      );
    }

    // The head office follows the profile in the same transaction. On the
    // move into UAE VAT mode, so do the starter codes: all of it, or none.
    const enteringUaeVatMode = !wasUaeVatMode && isUaeVatMode(organization);
    const saved = await this.organizations.manager.transaction(
      async (manager) => {
        const row = await manager
          .getRepository(Organization)
          .save(organization);
        await syncHeadOffice(manager, row, previousAddress);
        if (enteringUaeVatMode) await seedUaeStarterCodes(manager, tenantId);
        return row;
      },
    );
    return OrganizationsService.toDto(saved);
  }

  /** Relations are never wanted here; the tenant record is what is asked for. */
  private static toDto(organization: Organization): OrganizationProfileDto {
    return {
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      baseCurrency: organization.baseCurrency,
      legalName: organization.legalName ?? null,
      legalNameAr: organization.legalNameAr ?? null,
      taxId: organization.taxId ?? null,
      registrationNumber: organization.registrationNumber ?? null,
      email: organization.email ?? null,
      phone: organization.phone ?? null,
      website: organization.website ?? null,
      addressLine1: organization.addressLine1 ?? null,
      addressLine2: organization.addressLine2 ?? null,
      city: organization.city ?? null,
      region: organization.region ?? null,
      postalCode: organization.postalCode ?? null,
      country: organization.country ?? null,
      addressAr: organization.addressAr ?? null,
      documentFooter: organization.documentFooter ?? null,
      quoteProofRequiredDefault: organization.quoteProofRequiredDefault ?? false,
      workWeek: organization.workWeek ?? DEFAULT_WORK_WEEK,
      logoUrl: OrganizationsService.logoUrl(organization),
    };
  }

  /**
   * Where this organization's logo is served from, with a cache-buster.
   *
   * Relative, so it works on whatever host the API is reached at. `null` when
   * no logo has been uploaded, which is what every caller checks before
   * reserving space for one.
   */
  static logoUrl(organization: Organization): string | null {
    if (!organization.logoContentType) return null;
    const version = organization.logoUpdatedAt?.getTime() ?? 0;
    return `/organization/${organization.id}/logo?v=${version}`;
  }

  /**
   * Stores a new logo, replacing any previous one.
   *
   * The content type is taken from the allowlist rather than from the upload:
   * this file is served back inline, and a browser asked to render
   * `image/svg+xml` inline will run whatever script is inside it on the
   * origin that served it. Raster only, so there is nothing to run.
   */
  async setLogo(
    tenantId: string,
    file: { buffer: Buffer; mimetype: string; size: number } | undefined,
  ): Promise<OrganizationProfileDto> {
    if (!file?.buffer?.length) {
      throw new BadRequestException('No image was uploaded');
    }
    if (
      !LOGO_CONTENT_TYPES.includes(
        file.mimetype as (typeof LOGO_CONTENT_TYPES)[number],
      )
    ) {
      throw new BadRequestException(
        `A logo must be a PNG, JPEG or WebP image. ${file.mimetype} cannot be used.`,
      );
    }
    if (file.size > LOGO_MAX_BYTES) {
      throw new BadRequestException(
        `A logo must be under ${Math.round(LOGO_MAX_BYTES / 1024 / 1024)} MB.`,
      );
    }

    const organization = await this.findById(tenantId);
    organization.logoData = file.buffer;
    organization.logoContentType = file.mimetype;
    organization.logoUpdatedAt = new Date();

    return OrganizationsService.toDto(
      await this.organizations.save(organization),
    );
  }

  async clearLogo(tenantId: string): Promise<OrganizationProfileDto> {
    const organization = await this.findById(tenantId);
    organization.logoData = null;
    organization.logoContentType = null;
    organization.logoUpdatedAt = null;

    return OrganizationsService.toDto(
      await this.organizations.save(organization),
    );
  }

  /**
   * The logo bytes, for the public route.
   *
   * Takes an id rather than reading the session, because the customer opening
   * a quote link has none. A logo is on every document the business sends, so
   * it is not a secret; the id in the URL is one the holder of the link
   * already has.
   */
  async logo(tenantId: string): Promise<{ body: Buffer; contentType: string }> {
    const organization = await this.organizations.findOne({
      where: { id: tenantId },
    });
    if (!organization?.logoData || !organization.logoContentType) {
      throw new NotFoundException('This organization has no logo');
    }
    return {
      body: organization.logoData,
      contentType: organization.logoContentType,
    };
  }
}
