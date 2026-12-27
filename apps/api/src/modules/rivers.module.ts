import { Module } from '@nestjs/common';
import { FsRiversConfig } from '../adapters/fs-rivers-config';
import { RiversConfigController } from '../rivers/rivers-config.controller';

/** 多大河接入管理控制面（与 Goodloop 具体发布流水解耦） */
@Module({
  controllers: [RiversConfigController],
  providers: [
    { provide: FsRiversConfig, useFactory: () => new FsRiversConfig() },
  ],
  exports: [FsRiversConfig],
})
export class RiversModule {}
