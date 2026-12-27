import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EInvoicesController } from './e-invoices.controller';
import { EInvoicesService } from './e-invoices.service';
import { EInvoice, EInvoiceSettings } from './entities/e-invoice.entity';

@Module({
  imports: [TypeOrmModule.forFeature([EInvoice, EInvoiceSettings])],
  controllers: [EInvoicesController],
  providers: [EInvoicesService],
})
export class EInvoicingModule {}
