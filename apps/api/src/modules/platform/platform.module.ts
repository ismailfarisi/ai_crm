import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '@/modules/auth/auth.module';
import { BillingModule } from '@/modules/billing/billing.module';
import { InvitationsModule } from '@/modules/invitations/invitations.module';
import { UsersModule } from '@/modules/users/users.module';
import { PlatformAdmin } from './entities/platform-admin.entity';
import { PlatformAdminGuard } from './platform-admin.guard';
import { PlatformController } from './platform.controller';
import { PlatformService } from './platform.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([PlatformAdmin]),
    AuthModule,
    BillingModule,
    InvitationsModule,
    UsersModule,
  ],
  controllers: [PlatformController],
  providers: [PlatformService, PlatformAdminGuard],
})
export class PlatformModule {}
