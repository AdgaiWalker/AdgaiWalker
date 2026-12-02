import { Module } from '@nestjs/common';
import { PrismaAdapter } from './adapters/prisma.adapter';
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
    PrismaAdapter,
  ],
})
export class KernelModule {}
