import type { UserRole } from './tracker';

export const SIGNUP_MODES = ['open', 'invite'] as const;
export type SignupMode = (typeof SIGNUP_MODES)[number];

export function isSignupMode(value: unknown): value is SignupMode {
  return value === 'open' || value === 'invite';
}

export const INVITE_STATUSES = ['active', 'used', 'expired', 'revoked'] as const;
export type InviteStatus = (typeof INVITE_STATUSES)[number];

export interface SignupInviteRecord {
  id: string;
  tokenHash: string;
  tokenPrefix: string;
  email: string | null;
  label: string | null;
  maxUses: number;
  uses: number;
  expiresAt: number;
  revokedAt: number | null;
  lastUsedAt: number | null;
  createdByUserId: string | null;
  creatorEmail: string | null;
  createdAt: number;
}

export function inviteStatus(invite: SignupInviteRecord, now: number): InviteStatus {
  if (invite.revokedAt !== null) return 'revoked';
  if (invite.expiresAt <= now) return 'expired';
  if (invite.uses >= invite.maxUses) return 'used';
  return 'active';
}

export interface AdminUserRecord {
  id: string;
  email: string;
  displayName: string | null;
  baseCurrency: string;
  role: UserRole;
  disabledAt: number | null;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  transactionCount: number;
  activeTokenCount: number;
  lastSeenAt: number | null;
}

export interface AdminAuditRecord {
  id: string;
  actorUserId: string | null;
  actorEmail: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  detail: Record<string, unknown>;
  createdAt: number;
}

export interface AdminOverview {
  totalUsers: number;
  activeUsers: number;
  disabledUsers: number;
  superAdmins: number;
  activeInvites: number;
}
