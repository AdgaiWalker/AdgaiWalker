/** 管理后台能力探测与内容详情合同。 */
export type OpsCapabilityState = "available" | "unavailable" | "not-connected";
export type OpsCapabilityKey =
  | "contentRead"
  | "agentsRead"
  | "runsRead"
  | "agentExecute"
  | "agentDeploy"
  | "contentWrite"
  | "contentPublish"
  | "conversations";
export interface OpsCapability {
  key: OpsCapabilityKey;
  state: OpsCapabilityState;
  reason: string;
}
export interface OpsCapabilities {
  checkedAt: string;
  database: "sqlite";
  items: OpsCapability[];
}
export interface OpsContentDetail {
  slug: string;
  title: string;
  type: string;
  updatedAt: string;
  raw: string;
  hash: string;
  ext: ".md" | ".mdx";
}
