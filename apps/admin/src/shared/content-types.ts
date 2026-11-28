export interface CustomContentType {
  value: string;
  label: string;
}

export const DEFAULT_CONTENT_TYPES: CustomContentType[] = [
  { value: "knowledge", label: "知识文章 / 日记" },
  { value: "learn", label: "学习笔记" },
  { value: "idea", label: "灵感想法" },
  { value: "project", label: "项目" },
  { value: "tool", label: "工具" },
];
