import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FsDeletionManifestStore } from './fs-deletion-manifest.store';

let root = '';

afterEach(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = '';
});

describe('FsDeletionManifestStore', () => {
  it('persists an idempotent body-free deletion entry across store instances', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-deletion-manifest-'));
    const file = path.join(root, 'deletion-manifest.json');
    const entry = {
      tombstoneId: 'tombstone-1',
      conversationId: 'conversation-1',
      requestedAt: '2026-09-25T00:00:00.000Z',
    };

    await new FsDeletionManifestStore(file).record(entry);
    await new FsDeletionManifestStore(file).record(entry);

    await expect(new FsDeletionManifestStore(file).entries()).resolves.toEqual([entry]);
    await expect(fs.readFile(file, 'utf8')).resolves.not.toContain('message body');
  });

  it('fails closed when the manifest is malformed', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-deletion-manifest-'));
    const file = path.join(root, 'deletion-manifest.json');
    await fs.writeFile(file, '{broken');

    await expect(new FsDeletionManifestStore(file).entries()).rejects.toThrow('deletion-manifest-malformed');
  });

  it('rejects owner conflicts for an already recorded conversation', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-deletion-manifest-'));
    const file = path.join(root, 'deletion-manifest.json');
    const store = new FsDeletionManifestStore(file);

    await store.record({
      tombstoneId: 'tombstone-1',
      conversationId: 'conversation-1',
      requestedAt: '2026-09-25T00:00:00.000Z',
    });

    await expect(store.record({
      tombstoneId: 'tombstone-2',
      conversationId: 'conversation-1',
      requestedAt: '2026-09-25T00:01:00.000Z',
    })).rejects.toThrow('deletion-manifest-owner-conflict');
  });

  it('rejects malformed schemas, duplicate entries, and oversized payloads', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-deletion-manifest-'));
    const file = path.join(root, 'deletion-manifest.json');
    const store = new FsDeletionManifestStore(file);

    await fs.writeFile(file, JSON.stringify({ version: 2, updatedAt: '2026-09-25T00:00:00.000Z', entries: [] }));
    await expect(store.entries()).rejects.toThrow('deletion-manifest-malformed');

    await fs.writeFile(file, JSON.stringify({
      version: 1,
      updatedAt: '2026-09-25T00:00:00.000Z',
      entries: [{ tombstoneId: 't-1', conversationId: 'c-1', requestedAt: 'not-a-date' }],
    }));
    await expect(store.entries()).rejects.toThrow('deletion-manifest-malformed');

    await fs.writeFile(file, JSON.stringify({
      version: 1,
      updatedAt: '2026-09-25T00:00:00.000Z',
      entries: [
        { tombstoneId: 't-1', conversationId: 'c-1', requestedAt: '2026-09-25T00:00:00.000Z' },
        { tombstoneId: 't-1', conversationId: 'c-2', requestedAt: '2026-09-25T00:01:00.000Z' },
      ],
    }));
    await expect(store.entries()).rejects.toThrow('deletion-manifest-duplicate');

    await fs.writeFile(file, Buffer.alloc(64 * 1024 * 1024 + 1, 'a'));
    await expect(store.entries()).rejects.toThrow('deletion-manifest-too-large');
  });

  it('serializes concurrent record() calls without lost updates or queue poisoning', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-deletion-manifest-'));
    const file = path.join(root, 'deletion-manifest.json');
    const store = new FsDeletionManifestStore(file);

    const batch = Array.from({ length: 20 }, (_, i) => ({
      tombstoneId: `tombstone-${i}`,
      conversationId: `conversation-${i}`,
      requestedAt: new Date(Date.UTC(2026, 8, 25, 0, 0, i)).toISOString(),
    }));
    await Promise.all(batch.map((entry) => store.record(entry)));

    const conflict = store.record({
      tombstoneId: 'tombstone-conflict',
      conversationId: 'conversation-0',
      requestedAt: '2026-09-25T01:00:00.000Z',
    });
    const nextEntry = {
      tombstoneId: 'tombstone-20',
      conversationId: 'conversation-20',
      requestedAt: '2026-09-25T00:01:00.000Z',
    };
    const afterConflict = store.record(nextEntry);

    await expect(conflict).rejects.toThrow('deletion-manifest-owner-conflict');
    await expect(afterConflict).resolves.toBeUndefined();
    const entries = await store.entries();
    expect(entries).toHaveLength(21);
    expect(entries.map((item) => item.conversationId)).toContain('conversation-20');
  });
});
