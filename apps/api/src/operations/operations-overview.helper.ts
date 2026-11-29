import {
  rateOrNull,
  type ContentLedger,
  type OpsCapabilities,
  type OpsOverviewStats,
} from '@walker/shared';

export interface CapabilityReadinessFlags {
  contentReady: boolean;
  agentsReady: boolean;
  runsReady: boolean;
  executionReady: boolean;
  deploymentReady: boolean;
  conversationsReady: boolean;
  contentWriteReady: boolean;
  contentPublishReady: boolean;
}

const CAPABILITY_SPECS: ReadonlyArray<{
  key: OpsCapabilities['items'][number]['key'];
  ready: (flags: CapabilityReadinessFlags) => boolean;
  available: string;
  unavailable: string;
}> = [
  { key: 'contentRead', ready: (f) => f.contentReady, available: '可以浏览内容正本', unavailable: '暂时无法读取内容目录' },
  { key: 'agentsRead', ready: (f) => f.agentsReady, available: '可以查看已有角色', unavailable: '角色数据暂不可用' },
  { key: 'runsRead', ready: (f) => f.runsReady, available: '可以回看历史执行记录', unavailable: '运行数据暂不可用' },
  { key: 'agentExecute', ready: (f) => f.executionReady, available: '可以提交后台试跑，结果只来自实际运行记录', unavailable: '运行记录暂不可用' },
  { key: 'agentDeploy', ready: (f) => f.deploymentReady, available: '可以管理位置草稿；启用前须通过全部就绪检查', unavailable: '位置绑定数据暂不可用' },
  { key: 'conversations', ready: (f) => f.conversationsReady, available: '可以筛选和回看保留期内的访客会话', unavailable: '访客会话记录暂不可用' },
  { key: 'contentWrite', ready: (f) => f.contentWriteReady, available: '可在内容详情受控保存；保存不等于上线', unavailable: '内容写入或审计存储暂不可用' },
  { key: 'contentPublish', ready: (f) => f.contentPublishReady, available: '发布入口已接通；每次仍须通过审批和范围预检', unavailable: '发布记录或内容写入暂不可用' },
];

export function buildCapabilitiesItems(flags: CapabilityReadinessFlags): OpsCapabilities['items'] {
  return CAPABILITY_SPECS.map((spec) => {
    const ok = spec.ready(flags);
    return {
      key: spec.key,
      state: ok ? 'available' : 'unavailable',
      reason: ok ? spec.available : spec.unavailable,
    };
  });
}

export function summarizeLedgerStates(ledger: ContentLedger | null) {
  const stages = { draft: 0, review: 0, ready: 0, live: 0 };
  const versionStates = { workingAhead: 0, indexBehind: 0, indexUnknown: 0, inSync: 0 };
  for (const item of ledger?.items ?? []) {
    stages[item.stage] += 1;
    const { currentPublicHash, publishedHash, indexedHash } = item.publication;
    if (!publishedHash) continue;
    const workingAhead = Boolean(currentPublicHash && currentPublicHash !== publishedHash);
    const indexBehind = Boolean(indexedHash && indexedHash !== publishedHash);
    if (workingAhead) versionStates.workingAhead += 1;
    if (indexBehind) versionStates.indexBehind += 1;
    if (!indexedHash) versionStates.indexUnknown += 1;
    if (currentPublicHash === publishedHash && indexedHash === publishedHash) versionStates.inSync += 1;
  }
  return { stages, versionStates };
}

export function buildOverviewDrilldowns(input: {
  visitorMessages: number;
  dueActions: number;
  openActions: number;
  failedAnswers: number;
  stages: { draft: number; review: number; ready: number; live: number };
  versionStates: { workingAhead: number; indexBehind: number; indexUnknown: number; inSync: number };
  publicationAvailable: boolean;
}): OpsOverviewStats['drilldowns'] {
  const { visitorMessages, dueActions, openActions, failedAnswers, stages, versionStates, publicationAvailable } = input;
  return [
    { key: 'asks', label: '访客提问', count: visitorMessages, route: 'records', filter: 'tab=visitors' },
    { key: 'overdue', label: '已到期事项', count: dueActions, route: 'overview', filter: 'scope=overdue' },
    { key: 'openActions', label: '未完成事项', count: openActions, route: 'overview', filter: 'scope=open' },
    { key: 'readyStage', label: '工作区有改动', count: stages.ready, route: 'content', filter: 'stage=ready' },
    { key: 'reviewStage', label: '待审内容', count: stages.review, route: 'content', filter: 'stage=review' },
    ...(publicationAvailable ? [
      { key: 'workingAhead', label: '正本与线上不同', count: versionStates.workingAhead, route: 'content' as const, filter: 'version=working-ahead' },
      { key: 'indexBehind', label: '问答索引落后', count: versionStates.indexBehind, route: 'content' as const, filter: 'version=index-behind' },
    ] : []),
    { key: 'failedRuns', label: '失败运行', count: failedAnswers, route: 'records', filter: 'tab=visitors&runState=FAILED' },
  ];
}

export function buildOverviewProvenance(input: {
  window: OpsOverviewStats['provenance']['window'];
  from: string;
  to: string;
  hours: number;
  usageCoverage: number | null;
  answerRunsCount: number;
  unknownAnswers: number;
  publicationAvailable: boolean;
}): OpsOverviewStats['provenance'] {
  return {
    window: input.window,
    from: input.from,
    to: input.to,
    hours: input.hours,
    sources: [
      'ConversationMessage(role=visitor) + Clue → 提问数（按消息 id 去重）',
      'ConversationTurn + ConversationAttempt + Clue → 轮次与重生成',
      'AssistantRun(traceId→ExecutionRun) + ConversationMessage.delivery + Clue → 成功/降级/交付确认/未知',
      'ExecutionRun.tokensIn/tokensOut → 用量（缺失不计 0）',
      'Action + ReminderOccurrence → 到期与处置',
      'ContentChange + ContentRelease → 内容与发布',
      '内容台账 + 最近一次已确证发布 + 激活问答快照 → 三版本状态',
    ],
    missing: [
      {
        key: 'usage',
        note: '没有任何运行记录带用量时，总量为 null（不是 0）；覆盖率说明有多少运行带用量',
        coverage: input.usageCoverage,
      },
      {
        key: 'answerOutcome',
        note: '缺少 AssistantRun 关联的运行如实计入 unknown，不猜成成功',
        coverage: rateOrNull(input.answerRunsCount - input.unknownAnswers, input.answerRunsCount),
      },
      ...(!input.publicationAvailable
        ? [{ key: 'publication' as const, note: '发布事实暂不可读取；三版本状态待核对', coverage: null }]
        : []),
    ],
  };
}
