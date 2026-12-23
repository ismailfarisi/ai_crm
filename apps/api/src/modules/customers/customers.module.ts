import { CustomerMemoryController } from './customer-memory.controller';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CustomersController } from './customers.controller';
import { CustomersService } from './customers.service';
import { CustomerStatementService } from './customer-statement.service';
import { Customer } from './entities/customer.entity';
import { CustomerTooling } from './entities/customer-tooling.entity';
// Registered so the customer overview can read a customer's own documents
// through the shared entity manager; nothing here writes to them.
import { Quote } from '../quotes/entities/quote.entity';
import { Invoice } from '../quotes/entities/invoice.entity';
import { InvoicePayment } from '../quotes/entities/invoice-payment.entity';
import { SalesOrder } from '../orders/entities/sales-order.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { DocumentTemplatesModule } from '../document-templates/document-templates.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Customer,
      // Written when a quote is accepted; read by the quote editor.
      CustomerTooling,
      Quote,
      Invoice,
      InvoicePayment,
      SalesOrder,
      Organization,
    ]),
    DocumentTemplatesModule,
  ],
  controllers: [CustomersController, CustomerMemoryController],
  providers: [CustomersService, CustomerStatementService],
  exports: [CustomersService, CustomerStatementService],
})
export class CustomersModule {}
