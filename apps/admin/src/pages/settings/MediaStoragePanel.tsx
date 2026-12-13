/**
 * 系统设置 · 媒体存储面板（本地图片零配置默认 + Cloudflare R2 / S3 兼容对象存储直传）。
 * 纪律：
 * - `<form noValidate>` + `data-user-dirty` 防轮询覆写；
 * - Secret Access Key 只写不回显；留空保存保持已有密钥；
 * - 清除配置为 L3 破坏性操作：未配置时隐藏按钮，配置后经非阻塞 `<Dialog>` 确认（取消发 0 请求）。
 */
import { useEffect, useId, useRef, useState } from "react";
import { Check, Copy, HardDrive, PlugZap, Save, Trash2 } from "lucide-react";
import {
  useClearMediaStorageConfig,
  useMediaStorageConfig,
  useSaveMediaStorageConfig,
  useTestMediaStorage,
} from "../../api/queries";
import { Dialog } from "../../components/Dialog";

const R2_CORS_SNIPPET = JSON.stringify(
  [
    {
      AllowedOrigins: ["https://admin.iwalk.pro", "http://127.0.0.1:5174", "http://localhost:5174"],
      AllowedMethods: ["PUT", "GET", "HEAD"],
      AllowedHeaders: ["Content-Type"],
      MaxAgeSeconds: 3600,
    },
  ],
  null,
  2,
);

export function MediaStoragePanel() {
  const { data, isPending: loading, error: loadError } = useMediaStorageConfig();
  const saveConfig = useSaveMediaStorageConfig();
  const clearConfig = useClearMediaStorageConfig();
  const testStorage = useTestMediaStorage();

  const [endpoint, setEndpoint] = useState("");
  const [bucket, setBucket] = useState("");
  const [publicBaseUrl, setPublicBaseUrl] = useState("");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [region, setRegion] = useState("auto");
  const [userDirty, setUserDirty] = useState(false);
  const userDirtyRef = useRef(userDirty);
  userDirtyRef.current = userDirty;

  const [invalidField, setInvalidField] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [copiedCors, setCopiedCors] = useState(false);

  const endpointRef = useRef<HTMLInputElement>(null);
  const bucketRef = useRef<HTMLInputElement>(null);
  const publicUrlRef = useRef<HTMLInputElement>(null);
  const accessKeyRef = useRef<HTMLInputElement>(null);
  const secretKeyRef = useRef<HTMLInputElement>(null);
  const feedbackId = useId();

  useEffect(() => {
    if (!data || userDirtyRef.current) return;
    setEndpoint(data.endpoint);
    setBucket(data.bucket);
    setPublicBaseUrl(data.publicBaseUrl);
    setAccessKeyId(data.accessKeyId);
    setRegion(data.region || "auto");
    setSecretAccessKey("");
  }, [data]);

  useEffect(() => {
    if (loadError) {
      setFeedback({ ok: false, text: loadError instanceof Error ? loadError.message : "读取媒体存储配置失败" });
    }
  }, [loadError]);

  const markDirty = (field?: string) => {
    setUserDirty(true);
    if (field && invalidField === field) setInvalidField(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setInvalidField(null);

    if (!endpoint.trim().startsWith("https://") && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(endpoint.trim())) {
      setInvalidField("endpoint");
      setFeedback({ ok: false, text: "请填写有效的 Endpoint（https:// 开头，例如 R2 的 S3 API 地址）" });
      endpointRef.current?.focus();
      return;
    }
    if (!bucket.trim()) {
      setInvalidField("bucket");
      setFeedback({ ok: false, text: "请填写存储桶名称（Bucket）" });
      bucketRef.current?.focus();
      return;
    }
    if (!publicBaseUrl.trim().startsWith("https://") && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(publicBaseUrl.trim())) {
      setInvalidField("publicBaseUrl");
      setFeedback({ ok: false, text: "请填写有效的公开访问域名（https:// 开头）" });
      publicUrlRef.current?.focus();
      return;
    }
    if (!accessKeyId.trim()) {
      setInvalidField("accessKeyId");
      setFeedback({ ok: false, text: "请填写 Access Key ID" });
      accessKeyRef.current?.focus();
      return;
    }
    if (!secretAccessKey.trim() && !data?.hasSecretAccessKey) {
      setInvalidField("secretAccessKey");
      setFeedback({ ok: false, text: "首次开启对象存储需要填写 Secret Access Key" });
      secretKeyRef.current?.focus();
      return;
    }

    try {
      await saveConfig.mutateAsync({
        endpoint: endpoint.trim(),
        region: region.trim() || "auto",
        bucket: bucket.trim(),
        publicBaseUrl: publicBaseUrl.trim(),
        accessKeyId: accessKeyId.trim(),
        ...(secretAccessKey.trim() ? { secretAccessKey: secretAccessKey.trim() } : {}),
      });
      setSecretAccessKey("");
      setUserDirty(false);
      setFeedback({ ok: true, text: "对象存储配置已保存；图片与视频上传将直接走浏览器直传" });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : "保存媒体存储配置失败" });
    }
  };

  const handleTest = async () => {
    setFeedback(null);
    try {
      const res = await testStorage.mutateAsync();
      setFeedback({
        ok: res.ok,
        text: res.latencyMs > 0 ? `${res.detail}（${res.latencyMs} ms）` : res.detail,
      });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : "测试连通失败" });
    }
  };

  const handleConfirmClear = async () => {
    setFeedback(null);
    try {
      await clearConfig.mutateAsync();
      setEndpoint("");
      setBucket("");
      setPublicBaseUrl("");
      setAccessKeyId("");
      setSecretAccessKey("");
      setRegion("auto");
      setUserDirty(false);
      setFeedback({ ok: true, text: "已清除对象存储配置并切回本地图片模式" });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : "清除配置失败" });
    } finally {
      setConfirmClearOpen(false);
    }
  };

  const handleCopyCors = async () => {
    try {
      await navigator.clipboard.writeText(R2_CORS_SNIPPET);
      setCopiedCors(true);
      setTimeout(() => setCopiedCors(false), 1800);
    } catch {
      setFeedback({ ok: false, text: "剪贴板不可用，请手动复制上方 CORS 规则" });
    }
  };

  const isS3Mode = data?.mode === "s3";
  const busy = saveConfig.isPending || clearConfig.isPending || testStorage.isPending;

  return (
    <section className="panel stack">
      <div className="panel-heading">
        <h2 style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <HardDrive size={16} aria-hidden="true" /> 媒体存储（图片与视频）
        </h2>
        <span className={isS3Mode ? "badge green" : "badge"}>
          {loading ? "读取中…" : isS3Mode ? "对象存储直传 (R2 / S3)" : "本地图片模式"}
        </span>
      </div>

      <p className="muted" style={{ margin: 0 }}>
        {isS3Mode
          ? "图片与视频均由浏览器直传至对象存储，不消耗服务器带宽。"
          : "当前开箱即用：粘贴/拖拽图片会自动压缩并随文章一起发布上线；如需上传本地视频，填入免费的 Cloudflare R2（10 GB + 0 流量费）即可。"}
      </p>

      {feedback ? (
        <div id={feedbackId} className="notice" role={feedback.ok ? "status" : "alert"}>
          {feedback.text}
        </div>
      ) : null}

      <form noValidate onSubmit={(e) => void handleSave(e)} className="stack" style={{ maxWidth: 520 }}>
        <label className="field-col" htmlFor="media-endpoint">
          S3 Endpoint 地址
          <input
            ref={endpointRef}
            id="media-endpoint"
            type="url"
            placeholder="https://<account-id>.r2.cloudflarestorage.com"
            data-user-dirty={userDirty ? "true" : undefined}
            aria-invalid={invalidField === "endpoint" || undefined}
            aria-describedby={invalidField === "endpoint" && feedback ? feedbackId : undefined}
            value={endpoint}
            onChange={(e) => { setEndpoint(e.target.value); markDirty("endpoint"); }}
          />
        </label>

        <div className="media-form-row">
          <label className="field-col" htmlFor="media-bucket">
            Bucket 名称
            <input
              ref={bucketRef}
              id="media-bucket"
              type="text"
              placeholder="walker-media"
              data-user-dirty={userDirty ? "true" : undefined}
              aria-invalid={invalidField === "bucket" || undefined}
              aria-describedby={invalidField === "bucket" && feedback ? feedbackId : undefined}
              value={bucket}
              onChange={(e) => { setBucket(e.target.value); markDirty("bucket"); }}
            />
          </label>
          <label className="field-col" htmlFor="media-region">
            Region（R2 填 auto）
            <input
              id="media-region"
              type="text"
              placeholder="auto"
              data-user-dirty={userDirty ? "true" : undefined}
              value={region}
              onChange={(e) => { setRegion(e.target.value); markDirty(); }}
            />
          </label>
        </div>

        <label className="field-col" htmlFor="media-public-url">
          公开访问域名（Public URL / 自定义域名）
          <input
            ref={publicUrlRef}
            id="media-public-url"
            type="url"
            placeholder="https://media.iwalk.pro"
            data-user-dirty={userDirty ? "true" : undefined}
            aria-invalid={invalidField === "publicBaseUrl" || undefined}
            aria-describedby={invalidField === "publicBaseUrl" && feedback ? feedbackId : undefined}
            value={publicBaseUrl}
            onChange={(e) => { setPublicBaseUrl(e.target.value); markDirty("publicBaseUrl"); }}
          />
        </label>

        <label className="field-col" htmlFor="media-access-key">
          Access Key ID
          <input
            ref={accessKeyRef}
            id="media-access-key"
            type="text"
            autoComplete="off"
            placeholder="R2 API Token Access Key ID"
            data-user-dirty={userDirty ? "true" : undefined}
            aria-invalid={invalidField === "accessKeyId" || undefined}
            aria-describedby={invalidField === "accessKeyId" && feedback ? feedbackId : undefined}
            value={accessKeyId}
            onChange={(e) => { setAccessKeyId(e.target.value); markDirty("accessKeyId"); }}
          />
        </label>

        <label className="field-col" htmlFor="media-secret-key">
          Secret Access Key
          <input
            ref={secretKeyRef}
            id="media-secret-key"
            type="password"
            autoComplete="new-password"
            placeholder={data?.hasSecretAccessKey ? "已保存（留空保持不变）" : "填入 Secret Access Key"}
            data-user-dirty={userDirty ? "true" : undefined}
            aria-invalid={invalidField === "secretAccessKey" || undefined}
            aria-describedby={invalidField === "secretAccessKey" && feedback ? feedbackId : undefined}
            value={secretAccessKey}
            onChange={(e) => { setSecretAccessKey(e.target.value); markDirty("secretAccessKey"); }}
          />
        </label>

        <div className="action-row">
          <button type="submit" className="btn btn-primary" disabled={busy || loading}>
            <Save size={14} aria-hidden="true" />{saveConfig.isPending ? "保存中…" : "保存配置"}
          </button>
          <button type="button" className="btn" disabled={busy || loading} onClick={() => void handleTest()}>
            <PlugZap size={14} aria-hidden="true" />{testStorage.isPending ? "检测中…" : "测试连通"}
          </button>
          {isS3Mode ? (
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy || loading}
              onClick={() => setConfirmClearOpen(true)}
            >
              <Trash2 size={14} aria-hidden="true" />切回本地模式
            </button>
          ) : null}
        </div>
      </form>

      <details className="tr-source-ref">
        <summary>如何免费接入 Cloudflare R2（3 步，含 CORS 规则）</summary>
        <div className="tr-source-ref-body stack">
          <p className="muted" style={{ margin: 0 }}>
            1. 在 Cloudflare R2 新建存储桶并开启公开访问（r2.dev 或绑定自定义域名）；
            2. 在 R2 API Tokens 创建 Object Read &amp; Write 令牌，将 Endpoint、Access Key、Secret Key 填到上方；
            3. 在存储桶 Settings → CORS Policy 粘贴下方规则以允许浏览器直传：
          </p>
          <pre className="runtime-pre">{R2_CORS_SNIPPET}</pre>
          <div>
            <button type="button" className="btn btn-ghost" onClick={() => void handleCopyCors()}>
              {copiedCors ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              {copiedCors ? "已复制 CORS 规则" : "复制 CORS JSON"}
            </button>
          </div>
        </div>
      </details>

      <Dialog open={confirmClearOpen} title="确认切回本地图片模式？" onClose={() => setConfirmClearOpen(false)}>
        <p style={{ margin: 0 }}>
          将清除已保存的对象存储配置与密钥（已上传到 R2 的既有媒体链接不受影响）。清除后仅支持本地图片上传，上传视频需重新配置。
        </p>
        <div className="action-row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" autoFocus onClick={() => setConfirmClearOpen(false)}>取消</button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={clearConfig.isPending}
            onClick={() => void handleConfirmClear()}
          >
            {clearConfig.isPending ? "清除中…" : "确认清除"}
          </button>
        </div>
      </Dialog>
    </section>
  );
}
