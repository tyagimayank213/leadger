import {
  ArgumentsHost, BadRequestException, Catch, HttpException, Logger, applyDecorators, createParamDecorator,
  type ExceptionFilter, type ExecutionContext, type PipeTransform,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { SameKeyError } from './db.js';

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

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('Error');
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (error instanceof HttpException) {
      const body = error.getResponse();
      return res.status(error.getStatus()).json(typeof body === 'string' ? { message: body } : body);
    }
    if (error instanceof SameKeyError) return res.status(400).json({ message: 'This key was already used for a different request' });
    this.log.error((error as Error)?.stack ?? String(error));
    return res.status(500).json({ message: 'Something went wrong. Nothing was saved.' });
  }
}

export const money = z.string().regex(/^\d{1,13}(\.\d{1,2})?$/, 'Enter an amount such as 250 or 250.50').refine((v) => Number(v) > 0, 'The amount must be more than zero');
export const day = z.iso.date();
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month such as 2026-12');
export const id = z.uuid();
export const name = z.string().trim().min(1, 'Enter a name').max(120);
