import { describe, expect, it } from 'vitest';
import {
  findPlacement,
  parseAssistantInteraction,
  placementContentAvailable,
  REGISTERED_PLACEMENTS,
  supportsDefaultPublicRunner,
} from './assistant-interaction.js';

describe('位置注册表', () => {
  it('只开放文章详情与全站检索问答；已下线位置与未登记位置返回 null', () => {
    expect(REGISTERED_PLACEMENTS.map((p) => p.key)).toEqual(['post-detail', 'site-search']);
    expect(findPlacement('post-detail')?.scopeKind).toBe('post');
    expect(findPlacement('site-search')?.scopeKind).toBe('site');
    expect(findPlacement('home-xiaoying')).toBeNull();
    expect(findPlacement('any-script')).toBeNull();
    expect(supportsDefaultPublicRunner('post-detail')).toBe(true);
    expect(supportsDefaultPublicRunner('site-search')).toBe(true);
    expect(supportsDefaultPublicRunner('home-xiaoying')).toBe(false);
    expect(supportsDefaultPublicRunner('unknown')).toBe(false);
  });

  it.each([
    ['post-detail', 'post-a', ['post-a'], true],
    ['post-detail', 'post-b', ['post-a'], false],
    ['site-search', 'site-public', ['post-a'], true],
    ['site-search', 'site-public', [], false],
    ['site-search', 'other-scope', ['post-a'], false],
    ['home-xiaoying', 'site-public', ['post-a'], false],
  ] as const)('placementContentAvailable(%s, %s) = %s', (key, slug, slugs, expected) => {
    expect(placementContentAvailable(key, slug, [...slugs])).toBe(expected);
  });
});

describe('assistant interaction event contract', () => {
  it('accepts only versioned panel events and validated identifiers', () => {
    expect(parseAssistantInteraction({
      schemaVersion: 1,
      eventId: 'event-key-0001',
      event: 'member-switch',
      placementKey: 'post-detail',
      scopeSlug: 'post-a',
      memberKey: 'public-member-2',
      occurredAt: '2026-09-25T00:00:00.000Z',
    })).toEqual({
      schemaVersion: 1,
      eventId: 'event-key-0001',
      event: 'member-switch',
      placementKey: 'post-detail',
      scopeSlug: 'post-a',
      memberKey: 'public-member-2',
      occurredAt: '2026-09-25T00:00:00.000Z',
    });
  });

  it('rejects unknown keys, arbitrary URLs, malformed IDs and missing event-specific fields', () => {
    const base = {
      schemaVersion: 1, eventId: 'event-key-0001', event: 'expose',
      placementKey: 'post-detail', scopeSlug: 'post-a',
    };
    expect(parseAssistantInteraction({ ...base, url: 'https://attacker.example' })).toBeNull();
    expect(parseAssistantInteraction({ ...base, props: { targetUrl: 'https://attacker.example' } })).toBeNull();
    expect(parseAssistantInteraction({ ...base, eventId: '!invalid!' })).toBeNull();
    expect(parseAssistantInteraction({ ...base, occurredAt: 'x'.repeat(1000) })).toBeNull();
    expect(parseAssistantInteraction({ ...base, event: 'citation-click' })).toBeNull();
    expect(parseAssistantInteraction({ ...base, event: 'feedback', messageId: 'message-1234567890abcdef12345678' })).toBeNull();
  });
});
