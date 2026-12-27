import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantEventRecorder } from './assistant-event-recorder.service';

const input = {
  id: 'recorder-event-1',
  eventId: 'v16-recorder-event-1',
  featureKey: 'assistant.interaction',
  event: 'open',
  actorType: 'visitor',
  conversationId: null,
  props: { scopeSlug: 'post-a' },
};
const noTombstone = { hasDeletionTombstone: vi.fn(async () => false) };

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('AssistantEventRecorder', () => {
  it('persists events directly and reports duplicate event IDs', async () => {
    const repository = {
      recordEvent: vi.fn().mockResolvedValueOnce('recorded').mockResolvedValueOnce('duplicate'),
    };
    const recorder = new AssistantEventRecorder(repository as never, noTombstone as never);

    await expect(recorder.record(input)).resolves.toEqual({ recorded: true, duplicate: false, queued: false });
    await expect(recorder.record(input)).resolves.toEqual({ recorded: false, duplicate: true, queued: false });
    expect(repository.recordEvent).toHaveBeenCalledTimes(2);
  });

  it('logs a warning and fails open without throwing on database error', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const repository = { recordEvent: vi.fn(async () => { throw new Error('database unavailable'); }) };
    const recorder = new AssistantEventRecorder(repository as never, noTombstone as never);

    await expect(recorder.record(input)).resolves.toEqual({ recorded: false, duplicate: false, queued: false });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('database unavailable'));
  });

  it('logs a warning and returns fail-open when a database write stalls past budget', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const repository = { recordEvent: vi.fn(() => new Promise<'recorded' | 'duplicate'>(() => {})) };
    const recorder = new AssistantEventRecorder(repository as never, noTombstone as never);

    const pending = recorder.record(input);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual({ recorded: false, duplicate: false, queued: false });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('timeout'));
  });

  it('suppresses events for a tombstoned conversation', async () => {
    const repository = { recordEvent: vi.fn(async () => 'recorded' as const) };
    const resources = { hasDeletionTombstone: vi.fn(async () => true) };
    const recorder = new AssistantEventRecorder(repository as never, resources as never);

    await expect(recorder.record({ ...input, conversationId: 'deleted-conversation' })).resolves.toEqual({
      recorded: false, duplicate: false, queued: false,
    });
    expect(repository.recordEvent).not.toHaveBeenCalled();
  });

  it('catches synchronous throws from repository.recordEvent with zero unhandled rejections', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const repository = {
      recordEvent: vi.fn(() => { throw new Error('sync-db-failure'); }),
    };
    const recorder = new AssistantEventRecorder(repository as never, noTombstone as never);

    await expect(recorder.record(input)).resolves.toEqual({ recorded: false, duplicate: false, queued: false });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('sync-db-failure'));
  });

  it('absorbs late async rejections after exceeding the 250ms budget without unhandled rejections', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      let rejectLate!: (err: Error) => void;
      const repository = {
        recordEvent: vi.fn(() => new Promise<'recorded' | 'duplicate'>((_, reject) => {
          rejectLate = reject;
        })),
      };
      const recorder = new AssistantEventRecorder(repository as never, noTombstone as never);

      const pending = recorder.record(input);
      await vi.advanceTimersByTimeAsync(250);
      await expect(pending).resolves.toEqual({ recorded: false, duplicate: false, queued: false });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('timeout'));

      rejectLate(new Error('late-rejection-after-timeout'));
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('fails open when tombstone lookup fails', async () => {
    const repository = { recordEvent: vi.fn(async () => 'recorded' as const) };
    const resources = { hasDeletionTombstone: vi.fn(async () => { throw new Error('tombstone-read-error'); }) };
    const recorder = new AssistantEventRecorder(repository as never, resources as never);

    await expect(recorder.record({ ...input, conversationId: 'conv-1' })).resolves.toEqual({
      recorded: true, duplicate: false, queued: false,
    });
    expect(repository.recordEvent).toHaveBeenCalledTimes(1);
  });
});
