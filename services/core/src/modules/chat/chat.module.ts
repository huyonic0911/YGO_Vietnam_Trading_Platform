import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MediaModule } from '../media/media.module';
import { TrustModule } from '../trust/trust.module';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';

@Module({ imports: [AuthModule, TrustModule, MediaModule], controllers: [ChatController], providers: [ChatService], exports: [ChatService] })
export class ChatModule {}
