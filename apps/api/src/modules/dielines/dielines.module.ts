import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiModule } from '../ai/ai.module';
import { ProductTemplate } from '../catalog/entities/product-template.entity';
import { Quote } from '../quotes/entities/quote.entity';
import { DielineReaderService } from './dieline-reader.service';
import { DielinesController } from './dielines.controller';
import { DielinesService } from './dielines.service';
import { Dieline } from './entities/dieline.entity';

@Module({
  imports: [
    AiModule,
    // A quote and its costing template are read, never written.
    TypeOrmModule.forFeature([Dieline, Quote, ProductTemplate]),
  ],
  controllers: [DielinesController],
  providers: [DielinesService, DielineReaderService],
})
export class DielinesModule {}
