import { Module } from '@nestjs/common';
import { ListingsModule } from '../listings/listings.module';
import { MediaModule } from '../media/media.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({ imports: [ListingsModule, MediaModule], controllers: [SearchController], providers: [SearchService] })
export class SearchModule {}
