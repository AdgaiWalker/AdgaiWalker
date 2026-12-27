/**
 * Goodloop（goodloop.si）后台发布控制面 HTTP 薄层：
 * 路由统一挂在私网 /admin/goodloop/*，自动受 Caddy Basic Auth + AdminTokenMiddleware
 * + SameOriginMiddleware + fail-closed AdminRequestLogMiddleware 保护（零改动公网白名单）。
 */
import { Body, Controller, Get, Inject, Param, Post } from '@nestjs/common';
import type {
  GoodloopInsertPosition,
  GoodloopMovePosition,
  GoodloopPublishTarget,
} from '@walker/shared/goodloop';
import { validationError } from '../common/http-error';
import { GoodloopSyncService } from './goodloop-sync.service';

function requireNonEmptyString(value: unknown, code: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw validationError(code);
  }
  return value.trim();
}

function assertConfirmTrue(body: { confirm?: unknown } | undefined): void {
  if (body?.confirm !== true) {
    throw validationError('confirm-required');
  }
}

function parseInsertPosition(raw: unknown): GoodloopInsertPosition {
  if (raw === 'first' || raw === 'last') return raw;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const after = (raw as { after?: unknown }).after;
    if (typeof after === 'string' && after.trim()) {
      return { after: after.trim() };
    }
  }
  throw validationError('invalid-position');
}

function parseMovePosition(raw: unknown): GoodloopMovePosition {
  if (raw === 'first' || raw === 'last') return raw;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as { after?: unknown; index?: unknown };
    if (typeof obj.after === 'string' && obj.after.trim()) {
      return { after: obj.after.trim() };
    }
    if (typeof obj.index === 'number' && Number.isInteger(obj.index) && obj.index >= 0) {
      return { index: obj.index };
    }
  }
  throw validationError('invalid-position');
}

function parseOptionalPublishTarget(raw: unknown): GoodloopPublishTarget | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw validationError('invalid-publish-target');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.mode === 'insert') {
    const groupId = requireNonEmptyString(obj.groupId, 'target-group-required');
    const position = parseInsertPosition(obj.position);
    return { mode: 'insert', groupId, position };
  }
  if (obj.mode === 'replace') {
    const doc = requireNonEmptyString(obj.doc, 'target-doc-required');
    return { mode: 'replace', doc };
  }
  throw validationError('invalid-publish-target');
}

@Controller('admin/goodloop')
export class GoodloopSyncController {
  constructor(
    @Inject(GoodloopSyncService)
    private readonly goodloop: GoodloopSyncService,
  ) {}

  @Get('tree')
  getTree() {
    return this.goodloop.getTree();
  }

  @Get('status')
  getAllStatuses() {
    return this.goodloop.getAllStatuses();
  }

  @Get('status/:slug')
  getStatus(@Param('slug') slug: string) {
    return this.goodloop.getStatus(slug);
  }

  @Post('publish/preview')
  previewPublish(@Body() body: { slug?: unknown; target?: unknown }) {
    const slug = requireNonEmptyString(body?.slug, 'slug-required');
    const target = parseOptionalPublishTarget(body?.target);
    return this.goodloop.previewPublish({ slug, target });
  }

  @Post('publish')
  publish(
    @Body()
    body: {
      slug?: unknown;
      target?: unknown;
      confirm?: unknown;
      idempotencyKey?: unknown;
    },
  ) {
    assertConfirmTrue(body);
    const slug = requireNonEmptyString(body?.slug, 'slug-required');
    const target = parseOptionalPublishTarget(body?.target);
    const idempotencyKey =
      typeof body?.idempotencyKey === 'string' && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim()
        : undefined;
    return this.goodloop.publish({
      slug,
      target,
      confirm: true,
      idempotencyKey,
    });
  }

  @Post('move')
  move(
    @Body()
    body: {
      doc?: unknown;
      targetGroupId?: unknown;
      position?: unknown;
      confirm?: unknown;
      idempotencyKey?: unknown;
    },
  ) {
    assertConfirmTrue(body);
    const doc = requireNonEmptyString(body?.doc, 'doc-required');
    const targetGroupId = requireNonEmptyString(body?.targetGroupId, 'target-group-required');
    const position = parseMovePosition(body?.position);
    const idempotencyKey =
      typeof body?.idempotencyKey === 'string' && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim()
        : undefined;
    return this.goodloop.move({
      doc,
      targetGroupId,
      position,
      confirm: true,
      idempotencyKey,
    });
  }

  @Post('remove')
  remove(
    @Body()
    body: {
      doc?: unknown;
      confirm?: unknown;
      idempotencyKey?: unknown;
    },
  ) {
    assertConfirmTrue(body);
    const doc = requireNonEmptyString(body?.doc, 'doc-required');
    const idempotencyKey =
      typeof body?.idempotencyKey === 'string' && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim()
        : undefined;
    return this.goodloop.remove({
      doc,
      confirm: true,
      idempotencyKey,
    });
  }

  @Post('reconcile/:key')
  reconcile(@Param('key') key: string) {
    return this.goodloop.reconcile(key);
  }
}
