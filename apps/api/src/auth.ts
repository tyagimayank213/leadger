import {
  Body, CanActivate, ConflictException, Controller, ExecutionContext, Get, HttpCode, HttpException, Inject, Injectable, Post, Req, Res,
  SetMetadata, UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiTags } from '@nestjs/swagger';
import { hash, verify } from '@node-rs/argon2';
import type { Request, Response } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from './config.js';
import { Db } from './db.js';
import { Doc, UserId, Zod, name, type AuthedRequest } from './http.js';
import { createSpace } from './spaces.js';

const Public = () => SetMetadata('public', true);
const email = z.email('Enter a valid email address').trim().toLowerCase();
const Register = z.object({ fullName: name, email, password: z.string().min(10, 'Use at least 10 characters').max(200) });
const Login = z.object({ email, password: z.string().min(1).max(200) });
const Refresh = z.object({ refreshToken: z.string().max(200).optional() });
const COOKIE = 'ff_refresh';
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
// Checked when the email is unknown, so a wrong email takes as long as a wrong password.
const dummyHash = hash('no-such-account');

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}
  async canActivate(ctx: ExecutionContext) {
    if (this.reflector.getAllAndOverride<boolean>('public', [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = req.header('authorization')?.replace(/^Bearer /, '');
    if (!token) throw new UnauthorizedException('Please sign in');
    try {
      req.userId = (await jwtVerify(token, config.jwtSecret, { algorithms: ['HS256'], issuer: 'familyflow' })).payload.sub!;
      return true;
    } catch {
      throw new UnauthorizedException('Please sign in again');
    }
  }
}

const hits = new Map<string, { count: number; until: number }>();
function limit(req: Request, action: string, max = 20) {
  const key = `${action}:${req.ip}`;
  const now = Date.now();
  if (hits.size > 10_000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
  const entry = hits.get(key);
  if (!entry || entry.until < now) hits.set(key, { count: 1, until: now + 10 * 60_000 });
  else if (++entry.count > max) throw new HttpException('Too many attempts. Try again in a few minutes.', 429);
}

@Injectable()
export class AuthService {
  constructor(@Inject(Db) private readonly db: Db) {}

  async register(input: z.infer<typeof Register>) {
    const password_hash = await hash(input.password);
    if (await this.db.system.users.findUnique({ where: { email: input.email } })) throw new ConflictException('An account with this email already exists');
    const user = await this.db.system.$transaction(async (tx) => {
      const created = await tx.users.create({ data: { email: input.email, full_name: input.fullName, password_hash } });
      await createSpace(tx, { kind: 'personal', owner_user_id: created.id });
      return created;
    });
    return this.issue(user.id, randomUUID());
  }

  async login(input: z.infer<typeof Login>) {
    const user = await this.db.system.users.findUnique({ where: { email: input.email } });
    const ok = await verify(user?.password_hash ?? (await dummyHash), input.password);
    if (user?.locked_until && user.locked_until > new Date()) throw new HttpException('Too many wrong passwords. Try again in 15 minutes.', 429);
    if (!user || !ok) {
      if (user) {
        const failed = user.failed_logins + 1;
        await this.db.system.users.update({ where: { id: user.id }, data: failed >= 8 ? { failed_logins: 0, locked_until: new Date(Date.now() + 15 * 60_000) } : { failed_logins: failed } });
      }
      throw new UnauthorizedException('The email or password is wrong');
    }
    if (user.status !== 'active') throw new UnauthorizedException('This account is not active');
    await this.db.system.users.update({ where: { id: user.id }, data: { failed_logins: 0, locked_until: null } });
    return this.issue(user.id, randomUUID());
  }

  async refresh(token?: string) {
    if (!token) throw new UnauthorizedException('Please sign in');
    const session = await this.db.system.user_sessions.findUnique({ where: { refresh_token_hash: sha(token) }, include: { users: true } });
    if (!session || session.revoked_at || session.expires_at < new Date() || session.users.status !== 'active') throw new UnauthorizedException('Please sign in again');
    const claimed = await this.db.system.user_sessions.updateMany({ where: { id: session.id, rotated_at: null }, data: { rotated_at: new Date() } });
    if (claimed.count === 0) { // an old token was used again: someone may have copied it, so end every session in the chain
      await this.db.system.user_sessions.updateMany({ where: { family_token: session.family_token }, data: { revoked_at: new Date() } });
      throw new UnauthorizedException('Please sign in again');
    }
    return this.issue(session.user_id, session.family_token);
  }

  async logout(token?: string) {
    if (!token) return;
    const session = await this.db.system.user_sessions.findUnique({ where: { refresh_token_hash: sha(token) } });
    if (session) await this.db.system.user_sessions.updateMany({ where: { family_token: session.family_token }, data: { revoked_at: new Date() } });
  }

  private async issue(userId: string, chain: string) {
    const refreshToken = randomBytes(48).toString('base64url');
    await this.db.system.user_sessions.create({
      data: { user_id: userId, family_token: chain, refresh_token_hash: sha(refreshToken), expires_at: new Date(Date.now() + config.refreshDays * 86_400_000) },
    });
    const accessToken = await new SignJWT().setProtectedHeader({ alg: 'HS256' }).setSubject(userId).setIssuer('familyflow').setIssuedAt().setExpirationTime(`${config.accessMinutes}m`).sign(config.jwtSecret);
    return { accessToken, refreshToken };
  }
}

@ApiTags('Sign-in') @Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  /** Browsers keep the refresh token in a cookie that page scripts cannot read. Phones keep it in secure storage. */
  private send(req: Request, res: Response, tokens: { accessToken: string; refreshToken: string }) {
    if (req.header('x-client') !== 'web') return tokens;
    res.cookie(COOKIE, tokens.refreshToken, { httpOnly: true, secure: config.production, sameSite: 'strict', path: '/api/v1/auth', maxAge: config.refreshDays * 86_400_000 });
    return { accessToken: tokens.accessToken };
  }
  private token(req: Request, body: { refreshToken?: string }) {
    if (body.refreshToken) return body.refreshToken;
    if (req.header('x-client') !== 'web') return undefined; // the custom header blocks cross-site form posts
    return req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  }

  @Public() @Post('register') @Doc('Create an account', Register)
  async register(@Body(new Zod(Register)) body: z.infer<typeof Register>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    limit(req, 'register');
    return this.send(req, res, await this.auth.register(body));
  }
  @Public() @Post('login') @HttpCode(200) @Doc('Sign in', Login)
  async login(@Body(new Zod(Login)) body: z.infer<typeof Login>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    limit(req, 'login', 40);
    return this.send(req, res, await this.auth.login(body));
  }
  @Public() @Post('refresh') @HttpCode(200) @Doc('Get a new access token', Refresh)
  async refresh(@Body(new Zod(Refresh)) body: z.infer<typeof Refresh>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.send(req, res, await this.auth.refresh(this.token(req, body)));
  }
  @Public() @Post('logout') @HttpCode(204) @Doc('Sign out', Refresh)
  async logout(@Body(new Zod(Refresh)) body: z.infer<typeof Refresh>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(this.token(req, body));
    res.clearCookie(COOKIE, { path: '/api/v1/auth' });
  }
}

@ApiTags('Sign-in') @Controller('me')
export class MeController {
  constructor(@Inject(Db) private readonly db: Db) {}
  @Get() @Doc('Your profile, spaces and families')
  async me(@UserId() userId: string) {
    const user = await this.db.system.users.findUniqueOrThrow({ where: { id: userId }, select: { id: true, full_name: true, email: true, is_super_admin: true } });
    return this.db.asUser(userId, async (tx) => {
      const personal = await tx.spaces.findFirstOrThrow({ where: { owner_user_id: userId } });
      const members = await tx.family_members.findMany({ where: { user_id: userId, status: 'active' }, include: { families: { include: { spaces: true } }, roles: { include: { role_permissions: true } }, member_permission_overrides: true } });
      return {
        id: user.id, fullName: user.full_name, email: user.email, personalSpaceId: personal.id,
        families: members.map((m) => {
          const allowed = new Set(m.roles.role_permissions.map((p) => p.permission_code));
          for (const o of m.member_permission_overrides) o.allowed ? allowed.add(o.permission_code) : allowed.delete(o.permission_code);
          return { id: m.family_id, name: m.families.name, currency: m.families.currency, spaceId: allowed.has('finance.view') ? (m.families.spaces?.id ?? null) : null, memberId: m.id, role: m.roles.name, permissions: [...allowed].sort() };
        }),
      };
    });
  }
}
