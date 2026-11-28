import { Module } from '@nestjs/common';
import { DATABASE } from './database/database.port';
import { ADMIN_REQUEST_LOG } from './ports/admin-request-log.port';
import { PRISMA } from './ports/prisma.port';
import { kernelCoreRegistry } from './kernel/kernel-core.registry';
import { kernelContentRegistry } from './kernel/kernel-content.registry';
import { kernelExecutionRegistry } from './kernel/kernel-execution.registry';
import { kernelAssistantRegistry } from './kernel/kernel-assistant.registry';

@Module({
  controllers: [
    ...kernelExecutionRegistry.controllers,
    ...kernelAssistantRegistry.controllers,
    ...kernelContentRegistry.controllers,
    ...kernelCoreRegistry.controllers,
  ],
  providers: [
    ...kernelCoreRegistry.providers,
    ...kernelContentRegistry.providers,
    ...kernelExecutionRegistry.providers,
    ...kernelAssistantRegistry.providers,
  ],
  exports: [
    ADMIN_REQUEST_LOG,
    PRISMA,
    DATABASE,
  ],
})
export class KernelModule {}
