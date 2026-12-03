import { Module } from '@nestjs/common';
import { MediaProcessor } from './media.processor';
import { MediaService } from './media.service';
import { StorageService } from './storage.service';

/** Phần không cần HTTP: dùng chung cho API và worker. */
@Module({ providers: [StorageService, MediaService, MediaProcessor], exports: [StorageService, MediaService, MediaProcessor] })
export class MediaCoreModule {}
