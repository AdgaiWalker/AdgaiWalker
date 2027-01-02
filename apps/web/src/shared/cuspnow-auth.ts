/**
 * CuspNow ID (id.cuspnow.com) PKCE S256 client helper for iwalk.pro.
 * Stores ONLY short-lived access_token and handle in sessionStorage (never localStorage, never refresh_token).
 */

export interface CuspnowToolsSession {
  accessToken: string;
  handle: string;
  expiresAtMs: number;
}

export const DEFAULT_CUSPNOW_ISSUER = 'https://id.cuspnow.com';
export const DEFAULT_CUSPNOW_CLIENT_ID = 'iwalk-web';
export const CUSPNOW_AUTH_EVENT = 'walker:cuspnow-auth-change';

const SESSION_KEY = 'walker_cuspnow_tools_session_v1';
const PKCE_STATE_KEY = 'walker_cuspnow_pkce_state_v1';

type CallbackCompletion = {
  session: CuspnowToolsSession | null;
  restoredDraft: string | null;
  returnPath: string | null;
};

let inFlightCallback: { key: string; promise: Promise<CallbackCompletion> } | null = null;

function emitAuthChange(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(CUSPNOW_AUTH_EVENT));
}

function isSafeLocalPath(path: string | undefined): path is string {
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//');
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomToken(len = 32): string {
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  return toBase64Url(buf);
}

async function computeS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return toBase64Url(new Uint8Array(digest));
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const normalized = part.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function loadCuspnowToolsSession(): CuspnowToolsSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CuspnowToolsSession>;
    if (
      typeof parsed.accessToken !== 'string' ||
      typeof parsed.handle !== 'string' ||
      typeof parsed.expiresAtMs !== 'number' ||
      parsed.expiresAtMs <= Date.now()
    ) {
      window.sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return parsed as CuspnowToolsSession;
  } catch {
    return null;
  }
}

export function clearCuspnowToolsSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore storage errors
  }
  emitAuthChange();
}

export function subscribeCuspnowSession(
  listener: (session: CuspnowToolsSession | null) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => listener(loadCuspnowToolsSession());
  window.addEventListener(CUSPNOW_AUTH_EVENT, handler);
  return () => window.removeEventListener(CUSPNOW_AUTH_EVENT, handler);
}

async function beginPkceRedirect(params: {
  issuer: string;
  clientId: string;
  redirectUri: string;
  returnPath: string;
  pendingDraft?: string;
}): Promise<void> {
  if (typeof window === 'undefined') return;
  const codeVerifier = randomToken(32);
  const state = randomToken(24);
  const codeChallenge = await computeS256(codeVerifier);

  try {
    window.sessionStorage.setItem(
      PKCE_STATE_KEY,
      JSON.stringify({
        state,
        codeVerifier,
        redirectUri: params.redirectUri,
        returnPath: params.returnPath,
        pendingDraft: params.pendingDraft ?? '',
      }),
    );
  } catch {
    // ignore storage errors
  }

  const url = new URL('/authorize', params.issuer);
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid profile');
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  window.location.assign(url.toString());
}

export async function startCuspnowSiteLogin(params?: {
  issuer?: string;
  clientId?: string;
  returnPath?: string;
}): Promise<void> {
  if (typeof window === 'undefined') return;
  const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  await beginPkceRedirect({
    issuer: params?.issuer || DEFAULT_CUSPNOW_ISSUER,
    clientId: params?.clientId || DEFAULT_CUSPNOW_CLIENT_ID,
    redirectUri: `${window.location.origin}/`,
    returnPath: params?.returnPath ?? currentPath,
  });
}

export async function startCuspnowToolsLogin(params: {
  issuer: string;
  clientId: string;
  pendingDraft: string;
}): Promise<void> {
  if (typeof window === 'undefined') return;
  const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  await beginPkceRedirect({
    issuer: params.issuer,
    clientId: params.clientId,
    redirectUri: `${window.location.origin}/tools`,
    returnPath: currentPath,
    pendingDraft: params.pendingDraft,
  });
}

export async function completeCuspnowToolsCallbackIfPresent(params?: {
  issuer?: string;
  clientId?: string;
}): Promise<CallbackCompletion> {
  if (typeof window === 'undefined') {
    return { session: null, restoredDraft: null, returnPath: null };
  }
  const search = new URLSearchParams(window.location.search);
  const code = search.get('code');
  const state = search.get('state');
  if (!code || !state) {
    return { session: loadCuspnowToolsSession(), restoredDraft: null, returnPath: null };
  }

  const dedupeKey = `${code}:${state}`;
  if (inFlightCallback && inFlightCallback.key === dedupeKey) {
    return inFlightCallback.promise;
  }

  const issuer = params?.issuer || DEFAULT_CUSPNOW_ISSUER;
  const clientId = params?.clientId || DEFAULT_CUSPNOW_CLIENT_ID;

  const task = (async (): Promise<CallbackCompletion> => {
    interface SavedPkceState {
      state?: string;
      codeVerifier?: string;
      redirectUri?: string;
      returnPath?: string;
      pendingDraft?: string;
    }
    let saved: SavedPkceState | null = null;
    try {
      const raw = window.sessionStorage.getItem(PKCE_STATE_KEY);
      if (raw) {
        saved = JSON.parse(raw) as SavedPkceState;
        window.sessionStorage.removeItem(PKCE_STATE_KEY);
      }
    } catch {
      saved = null;
    }

    // Strip OAuth params from address bar cleanly
    search.delete('code');
    search.delete('state');
    const cleanedSearch = search.toString();
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${cleanedSearch ? `?${cleanedSearch}` : ''}`,
    );

    const safeReturnPath = isSafeLocalPath(saved?.returnPath) ? saved.returnPath : null;
    const restoredDraft = saved?.pendingDraft ?? null;

    if (!saved || saved.state !== state || !saved.codeVerifier || !saved.redirectUri) {
      return { session: loadCuspnowToolsSession(), restoredDraft, returnPath: safeReturnPath };
    }

    try {
      const res = await fetch(`${issuer.replace(/\/+$/, '')}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          code_verifier: saved.codeVerifier,
          redirect_uri: saved.redirectUri,
        }),
      });
      if (!res.ok) {
        return { session: null, restoredDraft, returnPath: safeReturnPath };
      }
      const json = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!json.access_token) {
        return { session: null, restoredDraft, returnPath: safeReturnPath };
      }
      const payload = decodeJwtPayload(json.access_token);
      const handle = typeof payload?.handle === 'string' ? payload.handle : 'member';
      const expiresAtMs =
        typeof payload?.exp === 'number'
          ? payload.exp * 1000
          : Date.now() + (json.expires_in ?? 900) * 1000;
      const session: CuspnowToolsSession = {
        accessToken: json.access_token,
        handle,
        expiresAtMs,
      };
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
      emitAuthChange();
      return { session, restoredDraft, returnPath: safeReturnPath };
    } catch {
      return { session: null, restoredDraft, returnPath: safeReturnPath };
    }
  })();

  inFlightCallback = { key: dedupeKey, promise: task };
  try {
    return await task;
  } finally {
    if (inFlightCallback?.key === dedupeKey) {
      inFlightCallback = null;
    }
  }
}

export function buildClubDiscussUrl(clubOrigin: string, question: string, answerText: string): string {
  const cleanOrigin = clubOrigin.replace(/\/+$/, '');
  const title = question.trim().slice(0, 72);
  const bodyMarkdown = [
    '### 原始问题',
    question.trim(),
    '',
    '### 在 iwalk.pro/tools 梳理的参考步骤',
    answerText.trim().slice(0, 1800),
    '',
    '### 希望继续讨论的点',
    '欢迎补充更省时的做法或实测反馈。',
  ].join('\n');
  const encoded = encodeURIComponent(
    JSON.stringify({
      category: 'question',
      title,
      bodyMarkdown,
      source: 'iwalk_tools',
    }),
  );
  if (cleanOrigin === 'https://club.goodloop.si' || cleanOrigin === 'https://goodloop.si/club') {
    return `https://goodloop.si/club?compose=1&source=iwalk_tools#draft=${encoded}`;
  }
  return `${cleanOrigin}/new?source=iwalk_tools#draft=${encoded}`;
}
