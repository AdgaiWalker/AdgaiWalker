/**
 * /tools（Intake）全站每日 AI 请求预算熔断器：
 * 复用现有 `AssistantBudget` 表（零新增 SQLite 迁移），按 `intake:YYYY-MM-DD` 独立记账。
 */
import { Inject, Injectable } from '@nestjs/common';
import { DailyBudgetTracker, todayCN } from '../assistant/assistant-common';
import { PrismaAdapter } from './prisma.adapter';

export const INTAKE_DAILY_LIMIT_DEFAULT = 150;

export function resolveIntakeDailyLimit(): number {
  const configured = Number(process.env.INTAKE_DAILY_LIMIT);
  return Number.isFinite(configured) && configured > 0
    ? Math.trunc(configured)
    : INTAKE_DAILY_LIMIT_DEFAULT;
}

@Injectable()
export class PrismaIntakeBudgetAdapter {
  private readonly tracker = new DailyBudgetTracker(resolveIntakeDailyLimit());

  constructor(@Inject(PrismaAdapter) private readonly prisma: PrismaAdapter) {}

  private dateKey(): string {
    return `intake:${todayCN()}`;
  }

  async consume(): Promise<{ exceeded: boolean }> {
    const key = this.dateKey();
    const res = await this.tracker.consume(key, async () => {
      const client = this.prisma.getClient();
      if (!client) return null;
      try {
        const row = await client.assistantBudget.upsert({
          where: { date: key },
          create: { date: key, requests: 1, tokensIn: 0, tokensOut: 0 },
          update: { requests: { increment: 1 } },
        });
        return row.requests;
      } catch {
        return null;
      }
    });
    return { exceeded: res.exceeded };
  }

  async recordTokens(tokensIn: number, tokensOut: number): Promise<void> {
    if (tokensIn <= 0 && tokensOut <= 0) return;
    const client = this.prisma.getClient();
    if (!client) return;
    const key = this.dateKey();
    await client.assistantBudget
      .upsert({
        where: { date: key },
        create: { date: key, requests: 0, tokensIn, tokensOut },
        update: { tokensIn: { increment: tokensIn }, tokensOut: { increment: tokensOut } },
      })
      .catch(() => {});
  }
}
