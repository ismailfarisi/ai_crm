import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { AuthenticatedRequest } from '@/common/types/authenticated-user';
import { PlatformAdmin } from './entities/platform-admin.entity';

/** Runs after the global JWT guard. Read from the database on every request. */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(
    @InjectRepository(PlatformAdmin)
    private readonly admins: Repository<PlatformAdmin>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { user } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (user && (await this.admins.existsBy({ userId: user.id }))) return true;
    throw new ForbiddenException('Only a platform admin can do this');
  }
}
