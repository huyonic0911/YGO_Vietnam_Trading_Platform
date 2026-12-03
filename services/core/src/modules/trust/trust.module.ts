import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { StrikesModule } from '../strikes/strikes.module';
import { ImpersonationService } from './impersonation.service';
import { LegitLinksService } from './legit-links.service';
import { VerificationService } from './verification.service';
import { TrustController } from './trust.controller';
import { TrustGuard } from './trust.guard';
import { TrustService } from './trust.service';

@Module({
  imports: [AuthModule, StrikesModule],
  controllers: [TrustController],
  providers: [TrustService, TrustGuard, LegitLinksService, VerificationService, ImpersonationService],
  exports: [TrustService, TrustGuard, LegitLinksService, VerificationService, ImpersonationService, StrikesModule, AuthModule],
})
export class TrustModule {}
