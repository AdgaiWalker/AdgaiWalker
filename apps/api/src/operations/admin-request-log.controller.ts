import { Controller, Get, Inject, Query } from '@nestjs/common';
import { PrismaAdapter } from '../adapters/prisma.adapter';
import { validationError } from '../common/http-error';

/** Authenticated backend HTTP timeline; no request or response payloads. */
@Controller('ops')
export class AdminRequestLogController {
  constructor(@Inject(PrismaAdapter) private readonly prisma: PrismaAdapter) {}

  @Get('admin-log')
  async list(@Query('limit') rawLimit?: string, @Query('before') before?: string, @Query('method') method?: string) {
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
        (before !== undefined && !/^[0-9a-f-]{36}$/i.test(before)) ||
        (method !== undefined && !['WRITE', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method))) {
      throw validationError('日志分页或方法参数不正确');
    }
    const rows = await this.prisma.requireClient().adminRequestLog.findMany({
      where: method === 'WRITE'
        ? { method: { in: ['POST', 'PUT', 'PATCH', 'DELETE'] } }
        : method ? { method } : undefined,
      ...(before ? { cursor: { id: before }, skip: 1 } : {}),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    return { items, next: hasMore ? items.at(-1)!.id : null };
  }
}
