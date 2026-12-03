import { Body, Controller, Get, Inject, Post, Put } from "@nestjs/common";
import {
  getAdminUsername,
  updateAdminPassword,
  verifyAdminPassword,
} from "../auth/admin-token.middleware";
import { getGuestQuota, updateGuestQuota } from "../adapters/prisma-guest-quota.adapter";
import { getJevRoiStats } from "../assistant/jev-fast-path.service";
import { ApiError, validationError } from "../common/http-error";
import { OperationsService } from "./operations.service";

/** 默认管理鉴权；不加入公开白名单。 */
@Controller("ops")
export class OperationsController {
  constructor(
    @Inject(OperationsService) private readonly operations: OperationsService,
  ) {}
  @Get("capabilities") capabilities() {
    return this.operations.capabilities();
  }
  @Put("admin-password")
  changePassword(
    @Body() body: { currentPassword?: unknown; newPassword?: unknown },
  ) {
    const currentPassword =
      typeof body?.currentPassword === "string" ? body.currentPassword.trim() : "";
    const newPassword =
      typeof body?.newPassword === "string" ? body.newPassword.trim() : "";
    if (!verifyAdminPassword(currentPassword)) {
      throw new ApiError("invalid-current-password", 400, "当前密码不正确");
    }
    if (newPassword.length < 6) {
      throw validationError("新密码长度至少为 6 位");
    }
    if (/[\r\n\0]/.test(newPassword)) {
      throw validationError("新密码不能包含换行或控制字符");
    }
    updateAdminPassword(newPassword);
    return { ok: true, username: getAdminUsername() };
  }

  @Get("guest-quota")
  async getGuestQuota() {
    const quota = getGuestQuota();
    const stats = await this.operations.guestQuotaStats();
    const jevRoi = getJevRoiStats();
    return { quota, ...stats, jevRoi };
  }

  @Put("guest-quota")
  updateGuestQuota(@Body() body: { quota?: unknown }) {
    const quota = Number(body?.quota);
    if (!Number.isInteger(quota) || quota < 1 || quota > 100000) {
      throw validationError("额度必须是 1 到 100000 之间的整数");
    }
    updateGuestQuota(quota);
    return { ok: true, quota };
  }

  @Post("guest-quota/reset")
  async resetGuestQuotas(@Body() body?: { confirm?: unknown }) {
    if (body?.confirm !== true) {
      throw validationError("清空访客额度需要显式确认（confirm: true）");
    }
    await this.operations.resetAllGuestQuotas();
    return { ok: true, quota: getGuestQuota() };
  }
}
