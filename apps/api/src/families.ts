import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Db, type FamilyDesk } from './db.js';
import { Doc, UserId, Zod, id, name } from './http.js';
import { PERMISSIONS, ROLE_NAMES } from './schema.js';
import { createSpace } from './spaces.js';

const NewFamily = z.object({ name });
const NewMember = z.object({ displayName: name, role: z.enum(ROLE_NAMES).default('Family Member') });
const ChangeMember = z.object({ role: z.enum(ROLE_NAMES).optional(), status: z.enum(['active', 'left']).optional() });
const Permissions = z.object({ overrides: z.array(z.object({ code: z.enum(PERMISSIONS), allowed: z.boolean() })).max(30) });
const Invite = z.object({ contact: z.string().trim().min(3).max(200), role: z.enum(ROLE_NAMES).default('Family Member'), memberId: id.optional() });
const Accept = z.object({ code: z.string().trim().toUpperCase().min(8).max(20) });
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

async function keepAnAdmin(desk: FamilyDesk) {
  if (!(await desk.members.count({ status: 'active', userId: { $ne: null }, role: 'Family Admin' }))) throw new BadRequestException('A family needs at least one admin');
}

@ApiTags('Families') @Controller('families')
export class FamiliesController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Post() @Doc('Create a family. You become its admin.', NewFamily)
  create(@UserId() userId: string, @Body(new Zod(NewFamily)) body: z.infer<typeof NewFamily>) {
    return this.db.transaction(async (session) => {
      const user = await this.db.raw('users').findOne({ _id: userId }, { session });
      const _id = randomUUID();
      const now = new Date();
      const space = await createSpace(this.db, session, { familyId: _id });
      await this.db.raw('families').insertOne({ _id, name: body.name, currency: space.currency, spaceId: space._id, createdBy: userId, createdAt: now, rev: 0 }, { session });
      await this.db.raw('family_members').insertOne({ _id: randomUUID(), familyId: _id, userId, displayName: user!.fullName, role: 'Family Admin', status: 'active', overrides: [], joinedAt: now }, { session });
      await this.db.raw('audit_logs').insertOne({ _id: randomUUID(), spaceId: space._id, actorUserId: userId, action: 'created', entity: 'family', entityId: _id, after: { name: body.name }, at: now }, { session });
      return { id: _id, name: body.name, spaceId: space._id };
    });
  }

  @Get(':id/members') @Doc('List members')
  members(@UserId() userId: string, @Param('id', new Zod(id)) familyId: string) {
    return this.db.readFamily(userId, familyId, async (desk) =>
      (await desk.members.all({}, { sort: { joinedAt: 1 } })).map((m) => ({ id: m._id, displayName: m.displayName, role: m.role, status: m.status, hasLogin: m.userId !== null, isYou: m.userId === userId, overrides: m.overrides })));
  }

  @Post(':id/members') @Doc('Add someone who will not use the app themselves', NewMember)
  addMember(@UserId() userId: string, @Param('id', new Zod(id)) familyId: string, @Body(new Zod(NewMember)) body: z.infer<typeof NewMember>) {
    return this.db.changeFamily(userId, familyId, 'members.manage', async (desk) => {
      const member = await desk.members.add({ userId: null, displayName: body.displayName, role: body.role, status: 'active', overrides: [], joinedAt: new Date() });
      await desk.audit('added', 'member', member._id, { name: body.displayName });
      return { id: member._id };
    });
  }

  @Patch(':id/members/:memberId') @Doc("Change a member's role, or mark them as left", ChangeMember)
  change(@UserId() userId: string, @Param('id', new Zod(id)) familyId: string, @Param('memberId', new Zod(id)) memberId: string, @Body(new Zod(ChangeMember)) body: z.infer<typeof ChangeMember>) {
    return this.db.changeFamily(userId, familyId, 'members.manage', async (desk) => {
      await desk.members.get(memberId, 'Member not found');
      await desk.members.set({ _id: memberId }, { role: body.role, status: body.status });
      await keepAnAdmin(desk);
      await desk.audit('changed', 'member', memberId, body);
      return { ok: true };
    });
  }

  @Put(':id/members/:memberId/permissions') @Doc("Adjust one member's permissions beyond their role", Permissions)
  permissions(@UserId() userId: string, @Param('id', new Zod(id)) familyId: string, @Param('memberId', new Zod(id)) memberId: string, @Body(new Zod(Permissions)) body: z.infer<typeof Permissions>) {
    return this.db.changeFamily(userId, familyId, 'members.manage', async (desk) => {
      await desk.members.get(memberId, 'Member not found');
      await desk.members.set({ _id: memberId }, { overrides: body.overrides });
      await desk.audit('changed', 'permissions', memberId, body);
      return { ok: true };
    });
  }

  @Post(':id/invitations') @Doc('Create an invitation code to share', Invite)
  invite(@UserId() userId: string, @Param('id', new Zod(id)) familyId: string, @Body(new Zod(Invite)) body: z.infer<typeof Invite>) {
    return this.db.changeFamily(userId, familyId, 'members.manage', async (desk) => {
      if (body.memberId && (await desk.members.get(body.memberId, 'Member not found')).userId) throw new BadRequestException('This person already has a login');
      const code = Array.from({ length: 10 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
      const expiresAt = new Date(Date.now() + 7 * 86_400_000);
      await desk.invitations.add({ contact: body.contact, role: body.role, memberId: body.memberId ?? null, codeHash: sha(code), expiresAt, acceptedAt: null, invitedBy: userId });
      await desk.audit('invited', 'member', body.memberId ?? null, { role: body.role });
      return { code, expiresAt };
    });
  }

  @Post('join') @Doc('Join a family with an invitation code', Accept)
  join(@UserId() userId: string, @Body(new Zod(Accept)) body: z.infer<typeof Accept>) {
    return this.db.transaction(async (session) => {
      const members = this.db.raw('family_members');
      const invite = await this.db.raw('family_invitations').findOneAndUpdate({ codeHash: sha(body.code), acceptedAt: null, expiresAt: { $gt: new Date() } }, { $set: { acceptedAt: new Date() } }, { session });
      if (!invite) throw new BadRequestException('This code is wrong, was already used or has expired');
      const existing = await members.findOne({ familyId: invite.familyId, userId }, { session });
      if (existing && (existing.status === 'active' || invite.memberId)) throw new ConflictException('You are already in this family');
      const user = await this.db.raw('users').findOne({ _id: userId }, { session });
      if (existing) await members.updateOne({ _id: existing._id }, { $set: { status: 'active', role: invite.role, overrides: [] } }, { session }); // someone who left is coming back
      else if (invite.memberId) {
        const linked = await members.updateOne({ _id: invite.memberId, familyId: invite.familyId, userId: null }, { $set: { userId, role: invite.role } }, { session });
        if (!linked.matchedCount) throw new BadRequestException('Someone already joined as this member');
      } else await members.insertOne({ _id: randomUUID(), familyId: invite.familyId, userId, displayName: user!.fullName, role: invite.role, status: 'active', overrides: [], joinedAt: new Date() }, { session });
      const family = await this.db.raw('families').findOne({ _id: invite.familyId }, { session });
      await this.db.raw('audit_logs').insertOne({ _id: randomUUID(), spaceId: family!.spaceId, actorUserId: userId, action: 'joined', entity: 'family', entityId: family!._id, after: {}, at: new Date() }, { session });
      return { id: family!._id, name: family!.name };
    });
  }
}
