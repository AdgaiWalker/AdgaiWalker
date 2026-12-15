import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { LockKeyhole } from "lucide-react";
import { adminSession, clearPrivateSession } from "../api/session";
import { onUnauthorized } from "../api/http";
import { LoadingState } from "../components/States";

export function SessionGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<"checking" | "locked" | "ready">("checking");
  const [message, setMessage] = useState("");
  const [username, setUsername] = useState("Dora");
  const [token, setToken] = useState("");
  const [invalidField, setInvalidField] = useState<"username" | "token" | null>(null);
  const [busy, setBusy] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);
  const tokenRef = useRef<HTMLInputElement>(null);
  const errorId = useId();

  useEffect(() => {
    let active = true;
    const lock = () => { clearPrivateSession(); if (active) setState("locked"); };
    const off = onUnauthorized(lock);
    window.addEventListener("walker:lock", lock);
    void adminSession.check().then((result) => {
      if (!active) return;
      setState(result.authenticated ? "ready" : "locked");
      const err = result.error as { code?: string; statusCode?: number; name?: string; message?: string } | undefined;
      const isExpectedUnauth =
        !err || err.code === "admin-auth-required" || err.statusCode === 401 || err.name === "AbortError";
      setMessage(isExpectedUnauth ? "" : (err.message ?? ""));
    });
    return () => { active = false; off(); window.removeEventListener("walker:lock", lock); };
  }, []);

  if (state === "checking") return <div className="access-screen"><LoadingState /></div>;
  if (state === "ready") return children;

  return (
    <main className="access-screen">
      <form
        noValidate
        className="access-card"
        onSubmit={async (event) => {
          event.preventDefault();
          setInvalidField(null);
          if (!username.trim()) {
            setInvalidField("username");
            setMessage("请输入账号");
            usernameRef.current?.focus();
            return;
          }
          if (!token.trim()) {
            setInvalidField("token");
            setMessage("请输入管理密码");
            tokenRef.current?.focus();
            return;
          }
          setBusy(true);
          const result = await adminSession.login({ username: username.trim(), token });
          setToken(""); setBusy(false);
          if (result.success) { setMessage(""); setState("ready"); }
          else setMessage(result.error?.message ?? "账号或密码不正确");
        }}
      >
        <span className="brand-mark">W</span>
        <h1>Walker 工作台</h1>
        <label htmlFor="admin-username">账号
          <input
            ref={usernameRef}
            id="admin-username"
            type="text"
            autoComplete="username"
            aria-invalid={invalidField === "username" || undefined}
            aria-describedby={invalidField === "username" && message ? errorId : undefined}
            value={username}
            onChange={(e) => { setUsername(e.target.value); if (invalidField === "username") setInvalidField(null); }}
          />
        </label>
        <label htmlFor="admin-token">密码
          <input
            ref={tokenRef}
            id="admin-token"
            type="password"
            autoComplete="current-password"
            autoFocus
            aria-invalid={invalidField === "token" || undefined}
            aria-describedby={invalidField === "token" && message ? errorId : undefined}
            value={token}
            onChange={(e) => { setToken(e.target.value); if (invalidField === "token") setInvalidField(null); }}
            placeholder="输入管理密码"
          />
        </label>
        {message ? <p id={errorId} className="error-text" role="alert">{message}</p> : null}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          <LockKeyhole size={15} aria-hidden="true" />{busy ? "验证中…" : "进入"}
        </button>
      </form>
    </main>
  );
}
