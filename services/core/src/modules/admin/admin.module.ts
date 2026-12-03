import { Module } from '@nestjs/common';
import { AuctionsCoreModule } from '../auctions/auctions.module';
import { DealsCoreModule } from '../deals/deals.module';
import { ReportsModule } from '../reports/reports.module';
import { AuthModule } from '../auth/auth.module';
import { TrustModule } from '../trust/trust.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { RolesGuard } from './roles.guard';

@Module({
  imports: [AuthModule, TrustModule, AuctionsCoreModule, DealsCoreModule, ReportsModule],
  controllers: [AdminController],
  providers: [AdminService, RolesGuard],
  exports: [RolesGuard],
})
export class AdminModule {}
