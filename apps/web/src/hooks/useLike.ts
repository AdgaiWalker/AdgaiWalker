/**
 * useLike — 页/容器侧：点赞门面编排（非 UI）
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatApiError } from '../api/format-api-error';
import { publicApi } from '../api/public-api';

export function useLike(path: string) {
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const pathRef = useRef(path);
  pathRef.current = path;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setCount(null);
    setError(null);
    void publicApi
      .getLikeCount(path)
      .then((d) => {
        if (!cancelled) setCount(d.count);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setCount(null);
          /* 读失败不刷红字吓人：赞依赖 API；无服务时静默 */
          void e;
          setError(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  const onLike = useCallback(() => {
    if (busyRef.current) return;
    const reqPath = path;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    void publicApi
      .like(reqPath)
      .then((data) => {
        if (mountedRef.current && pathRef.current === reqPath) setCount(data.count);
      })
      .catch((e: unknown) => {
        if (mountedRef.current && pathRef.current === reqPath) setError(formatApiError(e));
      })
      .finally(() => {
        busyRef.current = false;
        if (mountedRef.current && pathRef.current === reqPath) setBusy(false);
      });
  }, [path]);

  return { count, busy, error, onLike };
}
