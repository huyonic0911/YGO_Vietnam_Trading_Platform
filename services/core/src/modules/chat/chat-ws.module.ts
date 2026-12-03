import { Module } from '@nestjs/common';
import { ChatGateway } from './chat.gateway';
import { ChatModule } from './chat.module';
import { UsersModule } from '../users/users.module';

@Module({ imports: [ChatModule, UsersModule], providers: [ChatGateway], exports: [ChatGateway] })
export class ChatWsModule {}
