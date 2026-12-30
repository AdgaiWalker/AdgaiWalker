import { Module } from '@nestjs/common';
import { AiNextStepAdapter } from '../adapters/ai-nextstep.adapter';
import { DshAgentRunner } from '../adapters/dsh-agent.runner';
import { FsModelDirectory } from '../adapters/fs-model-directory';
import { FsPublicSnapshotRepository } from '../adapters/fs-public-snapshot.repository';
import { FsSiteContentIndex } from '../adapters/fs-site-content-index';
import { GeminiDirectRunner } from '../adapters/gemini-direct.runner';
import { OpenAiDirectRunner } from '../adapters/openai-direct.runner';
import { HarnessAssistantAdapter } from '../adapters/harness-assistant.adapter';
import { PrismaGuestQuotaAdapter } from '../adapters/prisma-guest-quota.adapter';
import { PrismaIntakeBudgetAdapter } from '../adapters/prisma-intake-budget.adapter';
import { RuleAssistantAdapter } from '../adapters/rule-assistant.adapter';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';
import { ASSISTANT_RUNNER, RULE_ASSISTANT } from '../ports/assistant-runner.port';
import { CONVERSATION_ABORTER, ConversationAbortRegistry } from '../ports/conversation-abort.port';
import { NEXT_STEP_STRATEGY } from '../ports/nextstep.port';
import { ResidentDshBroker } from '../runtime/resident-dsh-broker';

/** 访客助手与提问卡口共享的底层运行时（常驻 dsh、Gemini 直连、规则/Harness 适配器、配额与会话中止注册表） */
@Module({
  providers: [
    {
      provide: ResidentDshBroker,
      inject: [FsModelDirectory],
      useFactory: (directory: FsModelDirectory) => new ResidentDshBroker(null, directory),
    },
    {
      provide: DshAgentRunner,
      inject: [APP_CONFIG, ResidentDshBroker, FsModelDirectory],
      useFactory: (config: AppConfigPort, broker: ResidentDshBroker, directory: FsModelDirectory) =>
        new DshAgentRunner(config, broker, directory),
    },
    {
      provide: GeminiDirectRunner,
      inject: [FsModelDirectory],
      useFactory: (directory: FsModelDirectory) => new GeminiDirectRunner(directory),
    },
    {
      provide: OpenAiDirectRunner,
      inject: [FsModelDirectory],
      useFactory: (directory: FsModelDirectory) => new OpenAiDirectRunner(directory),
    },
    PrismaIntakeBudgetAdapter,
    {
      provide: NEXT_STEP_STRATEGY,
      inject: [
        APP_CONFIG,
        DshAgentRunner,
        FsSiteContentIndex,
        GeminiDirectRunner,
        FsPublicSnapshotRepository,
        PrismaIntakeBudgetAdapter,
        OpenAiDirectRunner,
      ],
      useFactory: (
        config: AppConfigPort,
        runner: DshAgentRunner,
        index: FsSiteContentIndex,
        gemini: GeminiDirectRunner,
        snapshotRepo: FsPublicSnapshotRepository,
        dailyBudget: PrismaIntakeBudgetAdapter,
        openai: OpenAiDirectRunner,
      ) => new AiNextStepAdapter(config, runner, index, undefined, undefined, gemini, snapshotRepo, dailyBudget, openai),
    },
    FsSiteContentIndex,
    { provide: RuleAssistantAdapter, useClass: RuleAssistantAdapter },
    { provide: RULE_ASSISTANT, useExisting: RuleAssistantAdapter },
    {
      provide: ASSISTANT_RUNNER,
      inject: [
        APP_CONFIG,
        FsSiteContentIndex,
        RuleAssistantAdapter,
        ResidentDshBroker,
        FsModelDirectory,
        GeminiDirectRunner,
      ],
      useFactory: (
        config: AppConfigPort,
        index: FsSiteContentIndex,
        rule: RuleAssistantAdapter,
        broker: ResidentDshBroker,
        directory: FsModelDirectory,
        gemini: GeminiDirectRunner,
      ) => new HarnessAssistantAdapter(config, index, rule, broker, undefined, directory, gemini),
    },
    PrismaGuestQuotaAdapter,
    PrismaIntakeBudgetAdapter,
    ConversationAbortRegistry,
    { provide: CONVERSATION_ABORTER, useExisting: ConversationAbortRegistry },
  ],
  exports: [
    ResidentDshBroker,
    DshAgentRunner,
    GeminiDirectRunner,
    OpenAiDirectRunner,
    NEXT_STEP_STRATEGY,
    FsSiteContentIndex,
    RuleAssistantAdapter,
    RULE_ASSISTANT,
    ASSISTANT_RUNNER,
    PrismaGuestQuotaAdapter,
    PrismaIntakeBudgetAdapter,
    ConversationAbortRegistry,
    CONVERSATION_ABORTER,
  ],
})
export class AssistantRuntimeModule {}
