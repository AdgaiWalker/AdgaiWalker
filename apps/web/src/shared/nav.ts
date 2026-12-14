/** 公开站导航与页脚配置（参考 Felix Rieseberg：关于 / 作品 / 文章 / 在线 + 右侧「问」胶囊）。 */
import { localizePath, type SiteLocale } from '@walker/shared';
import { getMessages } from '../i18n/messages';
import { dualEntry } from './dual-entry';
import { WEB_ROUTES } from './routes';

export type NavItem = {
  label: string;
  href: string;
  /** 匹配此路径前缀时点亮当前项；仅锚点跳转不点亮 */
  matchPrefix?: string;
};

export function getPrimaryNavItems(locale: SiteLocale): readonly NavItem[] {
  const { nav } = getMessages(locale);
  return [
    { label: nav.about, href: localizePath(WEB_ROUTES.me, locale), matchPrefix: localizePath(WEB_ROUTES.me, locale) },
    { label: nav.work, href: localizePath('/#work', locale) },
    { label: nav.posts, href: localizePath('/#posts', locale), matchPrefix: localizePath(dualEntry.browse.path, locale) },
    { label: nav.online, href: localizePath('/#online', locale) },
  ];
}

export function getFooterNavItems(locale: SiteLocale): readonly NavItem[] {
  const { nav } = getMessages(locale);
  return [
    { label: nav.home, href: localizePath(WEB_ROUTES.home, locale) },
    { label: nav.about, href: localizePath(WEB_ROUTES.me, locale) },
    { label: nav.work, href: localizePath('/#work', locale) },
    { label: nav.posts, href: localizePath(dualEntry.browse.path, locale) },
    { label: nav.graph, href: localizePath(WEB_ROUTES.graph, locale) },
    { label: nav.online, href: localizePath('/#online', locale) },
  ];
}

export const primaryNavItems: readonly NavItem[] = getPrimaryNavItems('zh-CN');
export const footerNavItems: readonly NavItem[] = getFooterNavItems('zh-CN');
