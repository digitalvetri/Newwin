import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import {
  reauthRequest,
  loginRequest,
  mfaSetupRequest,
  mfaVerifyRequest,
  passwordChangeRequest,
  passwordResetRequest,
  passwordResetRequestRequest,
} from '@newwin/contracts';
import type { Response } from 'express';
import type { z } from 'zod';
import { CONFIG, type AppConfig } from '../../config/config';
import { AllowDuringMfaSetup, Ctx, CurrentPrincipal, Public, SignedIn, type AppRequest, type Principal, type RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { notFound } from '../../common/errors';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { AuthService } from './auth.service';
import { SESSION_COOKIE, SessionService } from './session.service';

/** §27.4 Authentication. */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private setCookie(res: Response, token: string, expires: Date): void {
    res.cookie(SESSION_COOKIE, token, { httpOnly: true, secure: this.config.cookieSecure, sameSite: 'strict', path: '/', expires });
  }

  private clearCookie(res: Response): void {
    res.clearCookie(SESSION_COOKIE, { httpOnly: true, secure: this.config.cookieSecure, sameSite: 'strict', path: '/' });
  }

  @Post('login')
  @Public()
  @HttpCode(200)
  async login(@Ctx() ctx: RequestContext, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response, @Body(new ZodPipe(loginRequest)) body: z.infer<typeof loginRequest>) {
    const result = await this.auth.login(ctx, body.identifier, body.password, req.header('user-agent') ?? null);
    if (result.kind === 'session') this.setCookie(res, result.session.token, result.session.expiresAt);
    return { data: result.body };
  }

  @Post('mfa/verify')
  @Public()
  @HttpCode(200)
  async verify(@Ctx() ctx: RequestContext, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response, @Body(new ZodPipe(mfaVerifyRequest)) body: z.infer<typeof mfaVerifyRequest>) {
    const r = await this.auth.verifyMfa(ctx, body.challenge_id, body.code, body.recovery_code, req.header('user-agent') ?? null);
    this.setCookie(res, r.token, r.expiresAt);
    return { data: r.body };
  }

  @Post('logout')
  @SignedIn()
  @AllowDuringMfaSetup()
  @HttpCode(204)
  async logout(@Ctx() ctx: RequestContext, @CurrentPrincipal() p: Principal, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.sessions.revoke(p.sessionId);
    await this.audit.write(ctx, { action: 'auth.logout', entityType: 'user_session', entityId: p.sessionId });
    this.clearCookie(res);
  }

  @Get('session')
  @SignedIn()
  @AllowDuringMfaSetup()
  session(@CurrentPrincipal() p: Principal) {
    return {
      data: {
        user_id: p.userId,
        full_name: p.fullName,
        roles: p.roles,
        base_role: p.baseRole,
        permissions: [...p.permissions].sort(),
        agent_id: p.agentId,
        mfa_setup_required: p.mfaSetupRequired,
        expires_at: p.expiresAt,
        csrf_token: p.csrfToken,
        environment: this.config.env,
      },
    };
  }

  @Get('sessions')
  @SignedIn()
  async listSessions(@CurrentPrincipal() p: Principal) {
    const rows = await this.sessions.listOwn(p.userId);
    return { data: rows.map((r) => ({ ...r, current: r.id === p.sessionId })), meta: { next_cursor: null, total: rows.length } };
  }

  @Delete('sessions/:id')
  @SignedIn()
  @HttpCode(204)
  async endSession(@Ctx() ctx: RequestContext, @CurrentPrincipal() p: Principal, @Param('id', UuidParam) id: string): Promise<void> {
    const own = (await this.sessions.listOwn(p.userId)).some((s) => s.id === id);
    if (!own) throw notFound();
    await this.sessions.revoke(id);
    await this.audit.write(ctx, { action: 'auth.session_revoked', entityType: 'user_session', entityId: id });
  }

  @Post('reauth')
  @SignedIn()
  @HttpCode(200)
  async reauth(@Ctx() ctx: RequestContext, @CurrentPrincipal() p: Principal, @Body(new ZodPipe(reauthRequest)) body: z.infer<typeof reauthRequest>) {
    return { data: await this.auth.reauth(ctx, p, body) };
  }

  @Post('password/change')
  @SignedIn()
  @HttpCode(204)
  async changePassword(@Ctx() ctx: RequestContext, @CurrentPrincipal() p: Principal, @Body(new ZodPipe(passwordChangeRequest)) body: z.infer<typeof passwordChangeRequest>): Promise<void> {
    await this.auth.changePassword(ctx, p, body.current_password, body.new_password);
  }

  @Post('password/reset-request')
  @Public()
  @HttpCode(200)
  async resetRequest(@Ctx() ctx: RequestContext, @Body(new ZodPipe(passwordResetRequestRequest)) body: z.infer<typeof passwordResetRequestRequest>) {
    await this.auth.requestReset(ctx, body.identifier);
    return { data: { accepted: true } };
  }

  @Post('password/reset')
  @Public()
  @HttpCode(204)
  async reset(@Ctx() ctx: RequestContext, @Body(new ZodPipe(passwordResetRequest)) body: z.infer<typeof passwordResetRequest>): Promise<void> {
    await this.auth.resetPassword(ctx, body.token, body.new_password);
  }

  @Post('mfa/setup')
  @SignedIn()
  @AllowDuringMfaSetup()
  @HttpCode(200)
  async mfaSetup(@Ctx() ctx: RequestContext, @CurrentPrincipal() p: Principal, @Body(new ZodPipe(mfaSetupRequest)) body: z.infer<typeof mfaSetupRequest>) {
    return { data: await this.auth.setupMfa(ctx, p, body.code) };
  }
}
