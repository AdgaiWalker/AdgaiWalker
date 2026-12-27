import { describe, expect, it } from 'vitest';
import {
  CONTENT_PLACEMENTS,
  chapterOf,
  frontmatterForPlacement,
  getChapterById,
  getChapters,
  groupByChapter,
  parseChapterId,
  placementOf,
  type ContentPlacementId,
} from './chapters.js';

describe('chapters & placements SSOT', () => {
  it('每个写作栏目映射出的 frontmatter 往返 chapterOf / placementOf 一致', () => {
    for (const def of CONTENT_PLACEMENTS) {
      const fm = frontmatterForPlacement(def.id);
      expect(chapterOf(fm)).toBe(def.chapter);
      expect(placementOf(fm)).toBe(def.id);
    }
  });

  it('frontmatterForPlacement 按规范保留 learn 与 exchange 等既有形态', () => {
    expect(frontmatterForPlacement('see')).toEqual({ type: 'knowledge', hall: 'lab' });
    expect(frontmatterForPlacement('use')).toEqual({ type: 'knowledge', hall: 'condition' });
    expect(frontmatterForPlacement('use', { type: 'learn' })).toEqual({ type: 'learn', hall: 'kit' });
    expect(frontmatterForPlacement('use', { type: 'learn', hall: ' condition ' })).toEqual({
      type: 'learn',
      hall: 'condition',
    });
    expect(frontmatterForPlacement('make-idea')).toEqual({ type: 'idea', hall: 'showcase' });
    expect(frontmatterForPlacement('make-project')).toEqual({ type: 'project', hall: 'showcase' });
    expect(frontmatterForPlacement('make-project', { type: 'project', hall: ' exchange ' })).toEqual({
      type: 'project',
      hall: 'exchange',
    });
  });

  it('兼容历史 type 与 hall（wise / learn / tool / exchange / kit）', () => {
    expect(chapterOf({ type: 'wise' })).toBe('see');
    expect(placementOf({ type: 'wise' })).toBe('see');

    expect(chapterOf({ type: 'learn' })).toBe('use');
    expect(placementOf({ type: 'learn' })).toBe('use');
    expect(chapterOf({ type: 'knowledge', hall: ' kit ' })).toBe('use');
    expect(placementOf({ type: 'knowledge', hall: 'kit' })).toBe('use');

    expect(chapterOf({ type: 'tool' })).toBe('make');
    expect(placementOf({ type: 'tool' })).toBe('make-project');
    expect(chapterOf({ type: 'knowledge', hall: 'exchange' })).toBe('make');
    expect(placementOf({ type: 'knowledge', hall: 'exchange' })).toBe('make-project');
    expect(chapterOf({ type: 'idea', hall: 'lab' })).toBe('make');
    expect(placementOf({ type: 'idea', hall: 'lab' })).toBe('make-idea');
  });

  it('groupByChapter / parseChapterId / getChapterById 保持不变', () => {
    expect(getChapters('zh-CN')).toHaveLength(3);
    expect(getChapterById('use', 'zh-CN').no).toBe('02');
    expect(parseChapterId('USE')).toBe('use');
    expect(parseChapterId('lab')).toBeNull();
    expect(parseChapterId(null)).toBeNull();

    const groups = groupByChapter([
      { slug: 'a', type: 'project' },
      { slug: 'b', type: 'wise' },
      { slug: 'c', type: 'learn' },
      { slug: 'd', type: 'idea' },
    ]);
    expect(groups.map((g) => g.chapter.id)).toEqual(['see', 'use', 'make']);
    expect(groups[0]!.items.map((i) => i.slug)).toEqual(['b']);
    expect(groups[1]!.items.map((i) => i.slug)).toEqual(['c']);
    expect(groups[2]!.items.map((i) => i.slug)).toEqual(['a', 'd']);

    const ids: ContentPlacementId[] = CONTENT_PLACEMENTS.map((p) => p.id);
    expect(ids).toEqual(['see', 'use', 'make-idea', 'make-project']);
  });
});
