import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MediaController } from './media.controller';
import { MediaCoreModule } from './media-core.module';

@Module({ imports: [AuthModule, MediaCoreModule], controllers: [MediaController], exports: [MediaCoreModule] })
export class MediaModule {}
