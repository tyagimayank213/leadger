import {
  Body, CanActivate, ConflictException, Controller, ExecutionContext, Get, HttpCode, HttpException, Inject, Injectable, Post, Req, Res,
  SetMetadata, UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiTags } from '@nestjs/swagger';
import { hash, verify } from '@node-rs/argon2';
import type { Request, Response } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { MongoServerError } from 'mongodb';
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
    const passwordHash = await hash(input.password);
    const _id = randomUUID();
    try {
      await this.db.transaction(async (session) => {
        await this.db.raw('users').insertOne({ _id, email: input.email, fullName: input.fullName, passwordHash, failedLogins: 0, lockedUntil: null, isSuperAdmin: false, status: 'active', createdAt: new Date() }, { session });
        await createSpace(this.db, session, { ownerUserId: _id });
      });
    } catch (e) {
      if (e instanceof MongoServerError && e.code === 11000) throw new ConflictException('An account with this email already exists');
      throw e;
    }
    return this.issue(_id, randomUUID());
  }

  async login(input: z.infer<typeof Login>) {
    const users = this.db.raw('users');
    const user = await users.findOne({ email: input.email });
    const ok = await verify(user?.passwordHash ?? (await dummyHash), input.password);
    if (user?.lockedUntil && user.lockedUntil > new Date()) throw new HttpException('Too many wrong passwords. Try again in 15 minutes.', 429);
    if (!user || !ok) {
      if (user) {
        const now = await users.findOneAndUpdate({ _id: user._id }, { $inc: { failedLogins: 1 } }, { returnDocument: 'after' });
        if (now && now.failedLogins >= 8) await users.updateOne({ _id: user._id }, { $set: { failedLogins: 0, lockedUntil: new Date(Date.now() + 15 * 60_000) } });
      }
      throw new UnauthorizedException('The email or password is wrong');
    }
    if (user.status !== 'active') throw new UnauthorizedException('This account is not active');
    if (user.failedLogins || user.lockedUntil) await users.updateOne({ _id: user._id }, { $set: { failedLogins: 0, lockedUntil: null } });
    return this.issue(user._id, randomUUID());
  }

  async refresh(token?: string) {
    if (!token) throw new UnauthorizedException('Please sign in');
    const sessions = this.db.raw('user_sessions');
    const session = await sessions.findOne({ tokenHash: sha(token) });
    const user = session && (await this.db.raw('users').findOne({ _id: session.userId }));
    if (!session || session.revokedAt || session.expiresAt < new Date() || user?.status !== 'active') throw new UnauthorizedException('Please sign in again');
    const claimed = await sessions.updateOne({ _id: session._id, rotatedAt: null }, { $set: { rotatedAt: new Date() } });
    if (claimed.matchedCount === 0) { // an old token was used again: someone may have copied it, so end every session in the chain
      await sessions.updateMany({ chain: session.chain }, { $set: { revokedAt: new Date() } });
      throw new UnauthorizedException('Please sign in again');
    }
    return this.issue(session.userId, session.chain);
  }

  async logout(token?: string) {
    if (!token) return;
    const sessions = this.db.raw('user_sessions');
    const session = await sessions.findOne({ tokenHash: sha(token) });
    if (session) await sessions.updateMany({ chain: session.chain }, { $set: { revokedAt: new Date() } });
  }

  private async issue(userId: string, chain: string) {
    const refreshToken = randomBytes(48).toString('base64url');
    await this.db.raw('user_sessions').insertOne({ _id: randomUUID(), userId, chain, tokenHash: sha(refreshToken), expiresAt: new Date(Date.now() + config.refreshDays * 86_400_000), rotatedAt: null, revokedAt: null, createdAt: new Date() });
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
    const [user, personal, members] = await Promise.all([
      this.db.raw('users').findOne({ _id: userId }), this.db.raw('spaces').findOne({ ownerUserId: userId }), this.db.raw('family_members').find({ userId, status: 'active' }, { sort: { joinedAt: 1 } }).toArray(),
    ]);
    if (!user || !personal) throw new UnauthorizedException('Please sign in again');
    const families = new Map((await this.db.raw('families').find({ _id: { $in: members.map((m) => m.familyId) } }).toArray()).map((f) => [f._id, f]));
    return {
      id: user._id, fullName: user.fullName, email: user.email, personalSpaceId: personal._id,
      families: members.map((m) => {
        const family = families.get(m.familyId)!;
        const codes = this.db.permissionsOf(m);
        return { id: family._id, name: family.name, currency: family.currency, spaceId: codes.has('finance.view') ? family.spaceId : null, memberId: m._id, role: m.role, permissions: [...codes].sort() };
      }),
    };
  }
}
