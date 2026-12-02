import { Inject, Injectable, Optional } from "@nestjs/common";
import type { OpsCapabilities, OpsCapability } from "@walker/shared";
import { FsContentFileRepository } from "../adapters/fs-content-file.repository";
import { CONTENT_MUTATION_SERVICE, type ContentMutationPort } from "../ports/content-mutation.port";
import { PrismaContentReleaseRepository } from "../adapters/prisma-content-release.repository";
import { PrismaConversationQueryRepository } from "../adapters/prisma-conversation-query.repository";
import { PrismaAdapter } from "../adapters/prisma.adapter";

function capability(
  key: OpsCapability["key"],
  ok: boolean,
  available: string,
  unavailable: string,
): OpsCapability {
  return { key, state: ok ? "available" : "unavailable", reason: ok ? available : unavailable };
}

@Injectable()
export class OperationsService {
  constructor(
    @Inject(FsContentFileRepository)
    private readonly content: FsContentFileRepository,
    @Inject(PrismaConversationQueryRepository)
    private readonly conversations: PrismaConversationQueryRepository,
    @Inject(PrismaAdapter) private readonly prisma: PrismaAdapter,
    @Optional() @Inject(PrismaContentReleaseRepository)
    private readonly releasesRepo?: PrismaContentReleaseRepository,
    @Optional() @Inject(CONTENT_MUTATION_SERVICE)
    private readonly mutations?: ContentMutationPort,
  ) {}

  async capabilities(): Promise<OpsCapabilities> {
    const [content, conversations] = await Promise.allSettled([
      this.content.list(),
      Promise.resolve().then(() => this.conversations.health()),
    ]);
    const contentReady = content.status === "fulfilled";
    const db = this.prisma.getClient();
    const contentWriteReady = Boolean(contentReady && db && this.mutations);
    return {
      checkedAt: new Date().toISOString(),
      database: "sqlite",
      items: [
        capability("contentRead", contentReady, "可以浏览内容正本", "暂时无法读取内容目录"),
        capability("conversations", conversations.status === "fulfilled", "可以筛选和回看保留期内的访客会话", "访客会话记录暂不可用"),
        capability("contentWrite", contentWriteReady, "可在内容详情受控保存；保存不等于上线", "内容写入或审计存储暂不可用"),
        capability("contentPublish", Boolean(contentWriteReady && this.releasesRepo), "发布入口已接通；每次仍须通过审批和范围预检", "发布记录或内容写入暂不可用"),
      ],
    };
  }

  async guestQuotaStats(): Promise<{ activeGuests: number; totalExhausted: number }> {
    const db = this.prisma.getClient();
    if (!db) return { activeGuests: 0, totalExhausted: 0 };
    const now = new Date();
    const [activeGuests, all] = await Promise.all([
      db.guestQuota.count({ where: { expiresAt: { gt: now } } }),
      db.guestQuota.findMany({ select: { usedCount: true } }),
    ]);
    const quota = Number(process.env.WALKER_GUEST_INTAKE_QUOTA) || 15;
    const totalExhausted = all.filter((r) => r.usedCount >= quota).length;
    return { activeGuests, totalExhausted };
  }

  async resetAllGuestQuotas(): Promise<void> {
    const db = this.prisma.getClient();
    if (!db) return;
    await db.guestQuota.deleteMany({});
  }
}
