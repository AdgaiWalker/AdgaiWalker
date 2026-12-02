/**
 * 卡口向导的「卡点类型」单一配置（前端引导层）。
 */
export type IntakeTypeId = 'learn' | 'build' | 'write' | 'tool';

export interface IntakeTypeDef {
  id: IntakeTypeId;
  label: string;
  example: string;
}

export const INTAKE_TYPES: readonly IntakeTypeDef[] = [
  { id: 'learn', label: '想学会', example: '想学 AI，从哪开始？' },
  { id: 'build', label: '想做出', example: '要做一个报名表单收集信息' },
  { id: 'write', label: '想写清', example: '公众号文章写不出来，卡在选题' },
  { id: 'tool', label: '用工具', example: '改页面有 bug，不知道怎么排查' },
] as const;

export function intakeTypeById(id: IntakeTypeId): IntakeTypeDef {
  return INTAKE_TYPES.find((type) => type.id === id) ?? INTAKE_TYPES[0];
}
