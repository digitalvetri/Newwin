import { Inject, Injectable } from '@nestjs/common';
import type { BaseRole } from '@newwin/contracts';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import type { Principal } from '../../common/access';
import { SettingsService } from '../settings/settings.service';
import { hmacBase64Url, randomToken, sha256Hex } from './crypto';

export const SESSION_COOKIE = 'nw_session';

export interface UserAccess {
  baseRole: BaseRole;
  roles: string[];
  permissions: Set<string>;
}

/**
 * Server-side sessions (§4.4). The browser holds an opaque random token in an HttpOnly cookie;
 * only its SHA-256 is stored, so a database copy cannot be replayed. Sessions are checked on every
 * request, so revocation (sign-out, deactivation, password change) takes effect immediately.
 */
@Injectable()
export class SessionService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly settings: SettingsService,
  ) {}

  csrfFor(tokenHash: string): string {
    return hmacBase64Url(this.config.keys.session, `csrf:${tokenHash}`);
  }

  async access(userId: string, db: Executor = this.db): Promise<UserAccess> {
    const rows = await db
      .selectFrom('user_roles as ur')
      .innerJoin('roles as r', 'r.id', 'ur.role_id')
      .leftJoin('role_permissions as rp', 'rp.role_id', 'r.id')
      .select(['r.code', 'r.base_role', 'rp.permission_code'])
      .where('ur.user_id', '=', userId)
      .execute();
    const roles = [...new Set(rows.map((r) => r.code))];
    const permissions = new Set(rows.map((r) => r.permission_code).filter((x): x is string => !!x));
    // Field-agent bundles may never be combined with admin bundles; ADMIN wins only if every role is ADMIN-based.
    const bases = new Set(rows.map((r) => r.base_role));
    const baseRole: BaseRole = bases.size === 1 && bases.has('ADMIN') ? 'ADMIN' : 'FIELD_AGENT';
    if (bases.size > 1) throw new Error(`User ${userId} mixes ADMIN and FIELD_AGENT roles`);
    return { baseRole, roles, permissions };
  }

  /** Returns the raw token for the cookie. Call inside the transaction that authenticated the user. */
  async create(
    db: Executor,
    input: { userId: string; baseRole: BaseRole; mfaPassed: boolean; ip: string | null; deviceLabel: string | null },
  ): Promise<{ token: string; sessionId: string; expiresAt: Date; csrfToken: string }> {
    const hours = await this.settings.get<number>(input.baseRole === 'ADMIN' ? 'session_admin_absolute_hours' : 'session_agent_absolute_hours');
    const token = randomToken(32);
    const tokenHash = sha256Hex(token);
    const expiresAt = new Date(Date.now() + hours * 3_600_000);
    const row = await db
      .insertInto('user_sessions')
      .values({
        user_id: input.userId,
        token_hash: tokenHash,
        device_label: input.deviceLabel?.slice(0, 200) ?? null,
        ip_address: input.ip,
        mfa_passed_at: input.mfaPassed ? new Date() : null,
        expires_at: expiresAt,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { token, sessionId: row.id, expiresAt, csrfToken: this.csrfFor(tokenHash) };
  }

  /** Resolves a cookie token to a principal, or null when the session is unknown, revoked, expired or idle. */
  async authenticate(token: string): Promise<Principal | null> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const tokenHash = sha256Hex(token);
    const s = await this.db
      .selectFrom('user_sessions as s')
      .innerJoin('users as u', 'u.id', 's.user_id')
      .leftJoin('agent_profiles as ap', 'ap.user_id', 'u.id')
      .select([
        's.id', 's.user_id', 's.expires_at', 's.revoked_at', 's.last_seen_at', 's.mfa_passed_at',
        'u.full_name', 'u.status', 'u.mfa_enabled', 'ap.user_id as agent_id', 'ap.deactivated_at as agent_deactivated_at',
      ])
      .where('s.token_hash', '=', tokenHash)
      .executeTakeFirst();
    const now = new Date();
    if (!s || s.revoked_at || s.expires_at <= now || s.status !== 'active' || s.agent_deactivated_at) return null;

    const access = await this.access(s.user_id);
    if (access.baseRole === 'ADMIN') {
      const idleMinutes = await this.settings.get<number>('session_admin_idle_minutes');
      if (now.getTime() - s.last_seen_at.getTime() > idleMinutes * 60_000) {
        await this.revoke(s.id);
        return null;
      }
    }
    // A user with MFA on must have passed it in this session; anything else is a broken session.
    if (s.mfa_enabled && !s.mfa_passed_at) return null;
    const mfaRequired = access.baseRole === 'ADMIN' || (await this.agentMfaRequired());
    if (now.getTime() - s.last_seen_at.getTime() > 60_000) {
      await this.db.updateTable('user_sessions').set({ last_seen_at: now }).where('id', '=', s.id).execute();
    }
    return {
      userId: s.user_id,
      sessionId: s.id,
      fullName: s.full_name,
      baseRole: access.baseRole,
      roles: access.roles,
      permissions: access.permissions,
      agentId: access.baseRole === 'FIELD_AGENT' ? s.agent_id : null,
      mfaSetupRequired: mfaRequired && !s.mfa_enabled,
      expiresAt: s.expires_at,
      csrfToken: this.csrfFor(tokenHash),
    };
  }

  async agentMfaRequired(): Promise<boolean> {
    return this.settings.get<boolean>('agent_mfa_enabled');
  }

  async markMfaPassed(sessionId: string, db: Executor = this.db): Promise<void> {
    await db.updateTable('user_sessions').set({ mfa_passed_at: new Date() }).where('id', '=', sessionId).execute();
  }

  async revoke(sessionId: string, db: Executor = this.db): Promise<void> {
    await db.updateTable('user_sessions').set({ revoked_at: new Date() }).where('id', '=', sessionId).where('revoked_at', 'is', null).execute();
  }

  /** Revokes every open session of a user, optionally keeping one (the caller's own). */
  async revokeAll(userId: string, db: Executor = this.db, keepSessionId?: string): Promise<number> {
    let q = db.updateTable('user_sessions').set({ revoked_at: new Date() }).where('user_id', '=', userId).where('revoked_at', 'is', null);
    if (keepSessionId) q = q.where('id', '!=', keepSessionId);
    const r = await q.executeTakeFirst();
    return Number(r.numUpdatedRows);
  }

  async listOwn(userId: string) {
    return this.db
      .selectFrom('user_sessions')
      .select(['id', 'device_label', 'ip_address', 'created_at', 'last_seen_at', 'expires_at'])
      .where('user_id', '=', userId)
      .where('revoked_at', 'is', null)
      .where('expires_at', '>', new Date())
      .orderBy('last_seen_at', 'desc')
      .execute();
  }
}
