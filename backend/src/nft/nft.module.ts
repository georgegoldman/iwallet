import { Module } from '@nestjs/common';
import { NftController } from './nft.controller.js';
import { NftKioskService, nftKioskServiceSingleton } from './nft-kiosk.service.js';
import {
  NftArtworkStorageService,
  nftArtworkStorageSingleton,
} from './nft-artwork-storage.service.js';

@Module({
  controllers: [NftController],
  providers: [
    {
      provide: NftKioskService,
      useValue: nftKioskServiceSingleton,
    },
    {
      provide: NftArtworkStorageService,
      useValue: nftArtworkStorageSingleton,
    },
  ],
  exports: [NftKioskService, NftArtworkStorageService],
})
export class NftModule {}
