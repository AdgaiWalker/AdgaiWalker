import { Module } from '@nestjs/common';
import { AiNextStepAdapter } from '../adapters/ai-nextstep.adapter';
import { DshAgentRunner } from '../adapters/dsh-agent.runner';
import { FsAssistantEventSpool } from '../adapters/fs-assistant-event-spool';
import { FsModelDirectory } from '../adapters/fs-model-directory';
import { FsSiteContentIndex } from '../adapters/fs-site-content-index';
import { HarnessAssistantAdapter } from '../adapters/harness-assistant.adapter';
import { PrismaGuestQuotaAdapter } from '../adapters/prisma-guest-quota.adapter';
import { RuleAssistantAdapter } from '../adapters/rule-assistant.adapter';
import { JevFastPathService } from '../assistant/jev-fast-path.service';
import { APP_CONFIG, type AppConfigPort } from '../config/config.port';
import { ASSISTANT_RUNNER, RULE_ASSISTANT } from '../ports/assistant-runner.port';
import { CONVERSATION_ABORTER, ConversationAbortRegistry } from '../ports/conversation-abort.port';
import { NEXT_STEP_STRATEGY } from '../ports/nextstep.port';
import { ResidentDshBroker } from '../runtime/resident-dsh-broker';

/** 访客助手与提问卡口共享的底层运行时（常驻 dsh、规则/Harness 适配器、本地事件 spool、配额与会话中止注册表） */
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
      provide: NEXT_STEP_STRATEGY,
      inject: [APP_CONFIG, DshAgentRunner, FsSiteContentIndex],
      useFactory: (config: AppConfigPort, runner: DshAgentRunner, index: FsSiteContentIndex) =>
        new AiNextStepAdapter(config, runner, index),
    },
    FsSiteContentIndex,
    { provide: RuleAssistantAdapter, useClass: RuleAssistantAdapter },
    { provide: RULE_ASSISTANT, useExisting: RuleAssistantAdapter },
    {
      provide: ASSISTANT_RUNNER,
      inject: [APP_CONFIG, FsSiteContentIndex, RuleAssistantAdapter, ResidentDshBroker, FsModelDirectory],
      useFactory: (
        config: AppConfigPort,
        index: FsSiteContentIndex,
        rule: RuleAssistantAdapter,
        broker: ResidentDshBroker,
        directory: FsModelDirectory,
      ) => new HarnessAssistantAdapter(config, index, rule, broker, undefined, directory),
    },
    JevFastPathService,
    {
      provide: FsAssistantEventSpool,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfigPort) => new FsAssistantEventSpool(config.getDatabaseUrl()),
    },
    PrismaGuestQuotaAdapter,
    ConversationAbortRegistry,
    { provide: CONVERSATION_ABORTER, useExisting: ConversationAbortRegistry },
  ],
  exports: [
    ResidentDshBroker,
    DshAgentRunner,
    NEXT_STEP_STRATEGY,
    FsSiteContentIndex,
    RuleAssistantAdapter,
    RULE_ASSISTANT,
    ASSISTANT_RUNNER,
    JevFastPathService,
    FsAssistantEventSpool,
    PrismaGuestQuotaAdapter,
    ConversationAbortRegistry,
    CONVERSATION_ABORTER,
  ],
})
export class AssistantRuntimeModule {}
