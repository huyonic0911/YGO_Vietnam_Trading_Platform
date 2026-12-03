import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AuctionsCoreModule } from '../auctions/auctions.module';
import { StrikesModule } from '../strikes/strikes.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({ imports: [AuthModule, AuctionsCoreModule, StrikesModule], controllers: [ReportsController], providers: [ReportsService], exports: [ReportsService] })
export class ReportsModule {}
