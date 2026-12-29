import {
  ArgumentsHost, BadRequestException, Catch, HttpException, Logger, applyDecorators, createParamDecorator,
  type ExceptionFilter, type ExecutionContext, type PipeTransform,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Tx } from './db.js';
import { Prisma } from './generated/prisma/client.js';

export interface AuthedRequest extends Request { userId: string }

export const UserId = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().userId);
export const IdempotencyKey = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const key = ctx.switchToHttp().getRequest<Request>().header('idempotency-key');
  if (!key || key.length < 8 || key.length > 100) throw new BadRequestException('An Idempotency-Key header is required');
  return key;
});

export class Zod<T extends z.ZodType> implements PipeTransform {
  constructor(private readonly schema: T) {}
  transform(value: unknown): z.output<T> {
    const result = this.schema.safeParse(value ?? {});
    if (result.success) return result.data;
    throw new BadRequestException({
      message: result.error.issues[0]?.message ?? 'Invalid input',
      fields: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
}

export function Doc(summary: string, body?: z.ZodType, opts: { money?: boolean } = {}) {
  const parts: MethodDecorator[] = [ApiOperation({ summary })];
  if (body) parts.push(ApiBody({ schema: z.toJSONSchema(body, { io: 'input', target: 'openapi-3.0' }) as never }));
  if (opts.money) parts.push(ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Unique per attempt. Sending it twice saves once.' }));
  return applyDecorators(...parts);
}

/** Runs money-moving work once per key. The key is saved in the same database transaction as the money. */
export async function once<T>(tx: Tx, userId: string, key: string, input: unknown, work: () => Promise<T>): Promise<T> {
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const inserted = await tx.$executeRaw`insert into idempotency_keys (user_id, key, request_hash) values (${userId}::uuid, ${key}, ${hash}) on conflict do nothing`;
  if (inserted === 0) {
    const row = await tx.idempotency_keys.findUniqueOrThrow({ where: { user_id_key: { user_id: userId, key } } });
    if (row.request_hash !== hash) throw new BadRequestException('This key was already used for a different request');
    return row.response as T;
  }
  const result = JSON.parse(JSON.stringify(await work())) as T;
  await tx.idempotency_keys.update({ where: { user_id_key: { user_id: userId, key } }, data: { response: result as Prisma.InputJsonValue } });
  return result;
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('Error');
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (error instanceof HttpException) {
      const body = error.getResponse();
      return res.status(error.getStatus()).json(typeof body === 'string' ? { message: body } : body);
    }
    const text = String((error as Error)?.message ?? error);
    if (/row-level security|permission denied/i.test(text)) return res.status(403).json({ message: 'You do not have permission to do this' });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return res.status(404).json({ message: 'Not found' });
    this.log.error(text, (error as Error)?.stack);
    return res.status(500).json({ message: 'Something went wrong. Nothing was saved.' });
  }
}

export const money = z.string().regex(/^\d{1,13}(\.\d{1,2})?$/, 'Enter an amount such as 250 or 250.50').refine((v) => Number(v) > 0, 'The amount must be more than zero');
export const day = z.iso.date();
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month such as 2026-12');
export const id = z.uuid();
export const name = z.string().trim().min(1, 'Enter a name').max(120);
