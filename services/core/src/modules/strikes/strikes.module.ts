import { Module } from '@nestjs/common';
import { StrikesService } from './strikes.service';

@Module({ providers: [StrikesService], exports: [StrikesService] })
export class StrikesModule {}
