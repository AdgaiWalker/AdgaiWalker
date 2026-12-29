/**
 * 全站访客行为轨迹观察器：挂载于 <BrowserRouter> 内，随路由切换发出 nav 并维护生命周期采集。
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { initJourneyProbe, trackJourneyNav } from '../../shared/journey-probe';

export function JourneyProbeObserver() {
  const { pathname } = useLocation();

  useEffect(() => initJourneyProbe(), []);

  useEffect(() => {
    trackJourneyNav(pathname);
  }, [pathname]);

  return null;
}
