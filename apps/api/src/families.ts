import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { createHash, randomInt } from 'node:crypto';
import { z } from 'zod';
import { Db, type Tx } from './db.js';
import { Doc, UserId, Zod, id, name } from './http.js';
import { audit } from './ledger.js';
import { createSpace } from './spaces.js';

const ROLES = ['Family Admin', 'Family Member', 'Viewer'] as const;
const NewFamily = z.object({ name });
const NewMember = z.object({ displayName: name, role: z.enum(ROLES).default('Family Member') });
const ChangeMember = z.object({ role: z.enum(ROLES).optional(), status: z.enum(['active', 'left']).optional() });
const Permissions = z.object({ overrides: z.array(z.object({ code: z.string().max(60), allowed: z.boolean() })).max(30) });
const Invite = z.object({ contact: z.string().trim().min(3).max(200), role: z.enum(ROLES).default('Family Member'), memberId: id.optional() });
const Accept = z.object({ code: z.string().trim().toUpperCase().min(8).max(20) });
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

async function familySpace(tx: Tx, familyId: string) {
  const space = await tx.spaces.findFirst({ where: { family_id: familyId } });
  if (!space) throw new NotFoundException('Family not found');
  return space.id;
}
async function keepAnAdmin(tx: Tx, familyId: string) {
  const admins = await tx.family_members.count({ where: { family_id: familyId, status: 'active', user_id: { not: null }, roles: { name: 'Family Admin' } } });
  if (admins === 0) throw new BadRequestException('A family needs at least one admin');
}

@ApiTags('Families') @Controller('families')
export class FamiliesController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Post() @Doc('Create a family. You become its admin.', NewFamily)
  async create(@UserId() userId: string, @Body(new Zod(NewFamily)) body: z.infer<typeof NewFamily>) {
    return this.db.system.$transaction(async (tx) => {
      const user = await tx.users.findUniqueOrThrow({ where: { id: userId } });
      const role = await tx.roles.findFirstOrThrow({ where: { name: 'Family Admin', family_id: null } });
      const family = await tx.families.create({ data: { name: body.name, created_by: userId } });
      await tx.family_members.create({ data: { family_id: family.id, user_id: userId, display_name: user.full_name, role_id: role.id } });
      const space = await createSpace(tx, { kind: 'family', family_id: family.id });
      await audit(tx, userId, space.id, 'created', 'family', family.id, { name: family.name });
      return { id: family.id, name: family.name, spaceId: space.id };
    });
  }

  @Get(':id/members') @Doc('List members')
  members(@UserId() userId: string, @Param('id', new Zod(id)) familyId: string) {
    return this.db.asUser(userId, async (tx) => {
      const rows = await tx.family_members.findMany({ where: { family_id: familyId }, include: { roles: true, member_permission_overrides: true }, orderBy: { joined_at: 'asc' } });
      return rows.map((m) => ({ id: m.id, displayName: m.display_name, role: m.roles.name, status: m.status, hasLogin: m.user_id !== null, isYou: m.user_id === userId, overrides: m.member_permission_overrides.map((o) => ({ code: o.permission_code, allowed: o.allowed })) }));
    });
  }

  @Post(':id/members') @Doc('Add someone who will not use the app themselves', NewMember)
  addMember(@UserId() userId: string, @Param('id', new Zod(id)) familyId: string, @Body(new Zod(NewMember)) body: z.infer<typeof NewMember>) {
    return this.db.asUser(userId, async (tx) => {
      const role = await tx.roles.findFirstOrThrow({ where: { name: body.role, family_id: null } });
      const member = await tx.family_members.create({ data: { family_id: familyId, display_name: body.displayName, role_id: role.id } });
      await audit(tx, userId, await familySpace(tx, familyId), 'added', 'member', member.id, { name: body.displayName });
      return { id: member.id };
    });
  }

  @Patch(':id/members/:memberId') @Doc("Change a member's role, or mark them as left", ChangeMember)
  change(@UserId() userId: string, @Param('id', new Zod(id)) familyId: string, @Param('memberId', new Zod(id)) memberId: string, @Body(new Zod(ChangeMember)) body: z.infer<typeof ChangeMember>) {
    return this.db.asUser(userId, async (tx) => {
      const role = body.role ? await tx.roles.findFirstOrThrow({ where: { name: body.role, family_id: null } }) : undefined;
      const changed = await tx.family_members.updateMany({ where: { id: memberId, family_id: familyId }, data: { role_id: role?.id, status: body.status } });
      if (changed.count === 0) throw new ForbiddenException('You do not have permission to do this');
      await keepAnAdmin(tx, familyId);
      // Read the space before losing access, in case someone removes themselves.
      const space = await tx.spaces.findFirst({ where: { family_id: familyId } });
      if (space) await audit(tx, userId, space.id, 'changed', 'member', memberId, body);
      return { ok: true };
    });
  }

  @Put(':id/members/:memberId/permissions') @Doc("Adjust one member's permissions beyond their role", Permissions)
  permissions(@UserId() userId: string, @Param('id', new Zod(id)) familyId: string, @Param('memberId', new Zod(id)) memberId: string, @Body(new Zod(Permissions)) body: z.infer<typeof Permissions>) {
    return this.db.asUser(userId, async (tx) => {
      await tx.family_members.findFirstOrThrow({ where: { id: memberId, family_id: familyId } });
      await tx.member_permission_overrides.deleteMany({ where: { member_id: memberId } });
      await tx.member_permission_overrides.createMany({ data: body.overrides.map((o) => ({ member_id: memberId, permission_code: o.code, allowed: o.allowed })) });
      await audit(tx, userId, await familySpace(tx, familyId), 'changed', 'permissions', memberId, body);
      return { ok: true };
    });
  }

  @Post(':id/invitations') @Doc('Create an invitation code to share', Invite)
  invite(@UserId() userId: string, @Param('id', new Zod(id)) familyId: string, @Body(new Zod(Invite)) body: z.infer<typeof Invite>) {
    return this.db.asUser(userId, async (tx) => {
      const role = await tx.roles.findFirstOrThrow({ where: { name: body.role, family_id: null } });
      if (body.memberId) await tx.family_members.findFirstOrThrow({ where: { id: body.memberId, family_id: familyId, user_id: null } });
      const code = Array.from({ length: 10 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
      const expiresAt = new Date(Date.now() + 7 * 86_400_000);
      await tx.family_invitations.create({ data: { family_id: familyId, contact: body.contact, role_id: role.id, member_id: body.memberId, token_hash: sha(code), expires_at: expiresAt, invited_by: userId } });
      await audit(tx, userId, await familySpace(tx, familyId), 'invited', 'member', body.memberId ?? null, { role: body.role });
      return { code, expiresAt };
    });
  }

  @Post('join') @Doc('Join a family with an invitation code', Accept)
  async join(@UserId() userId: string, @Body(new Zod(Accept)) body: z.infer<typeof Accept>) {
    return this.db.system.$transaction(async (tx) => {
      const invite = await tx.family_invitations.findUnique({ where: { token_hash: sha(body.code) }, include: { families: true } });
      if (!invite || invite.accepted_at || invite.expires_at < new Date()) throw new BadRequestException('This code is wrong or has expired');
      const claimed = await tx.family_invitations.updateMany({ where: { id: invite.id, accepted_at: null }, data: { accepted_at: new Date() } });
      if (claimed.count === 0) throw new BadRequestException('This code was already used');
      if (await tx.family_members.findFirst({ where: { family_id: invite.family_id, user_id: userId } })) throw new ConflictException('You are already in this family');
      const user = await tx.users.findUniqueOrThrow({ where: { id: userId } });
      if (invite.member_id) await tx.family_members.update({ where: { id: invite.member_id }, data: { user_id: userId, role_id: invite.role_id } });
      else await tx.family_members.create({ data: { family_id: invite.family_id, user_id: userId, display_name: user.full_name, role_id: invite.role_id } });
      const space = await tx.spaces.findFirstOrThrow({ where: { family_id: invite.family_id } });
      await audit(tx, userId, space.id, 'joined', 'family', invite.family_id, {});
      return { id: invite.family_id, name: invite.families.name };
    });
  }
}
