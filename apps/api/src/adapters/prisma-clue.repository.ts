import { Inject, Injectable } from '@nestjs/common';
import type { CluePoolStatus, ClueSource } from '@walker/shared/assistant';
import { PrismaAdapter } from './prisma.adapter';

export interface ClueRecord {
  id: string;
  body: string;
  source: ClueSource;
  poolStatus: CluePoolStatus;
  anonId: string | null;
  createdAt: Date;
}

@Injectable()
export class PrismaClueRepository {
  constructor(@Inject(PrismaAdapter) private readonly prisma: PrismaAdapter) {}

  async create(input: {
    id: string;
    body: string;
    source: ClueSource;
    poolStatus: CluePoolStatus;
    anonId: string | null;
  }): Promise<ClueRecord> {
    const db = this.prisma.requireClient();
    const row = await db.clue.create({ data: input });
    return {
      id: row.id,
      body: row.body,
      source: row.source as ClueSource,
      poolStatus: row.poolStatus as CluePoolStatus,
      anonId: row.anonId,
      createdAt: row.createdAt,
    };
  }
}
