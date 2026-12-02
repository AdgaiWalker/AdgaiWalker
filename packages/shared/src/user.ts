/** 用户体系轻量类型定义（阶段四挂接插槽） */
export type UserRole = 'visitor' | 'member' | 'admin';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  iat: number;
  exp: number;
}

export interface AuthContext {
  actorType: 'guest' | 'user';
  userId?: string | null;
  email?: string | null;
  role?: UserRole;
  anonId?: string | null;
}
