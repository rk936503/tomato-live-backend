import { Injectable, PipeTransform } from '@nestjs/common';
import { createValidationPipe } from '../common/validation.pipe';
import { Env } from '../config/env';
import { EvalCreateOrderDto, normaliseEvalOrder } from '../eval/eval-order-format';
import { CreateOrderDto } from './orders.dto';

/** What the order service needs, whichever request format was used. */
export type OrderRequest = CreateOrderDto | EvalCreateOrderDto;

/** Chooses the request format. This is the only place where EVAL_MODE affects orders. */
@Injectable()
export class CreateOrderPipe implements PipeTransform<unknown, Promise<OrderRequest>> {
  private readonly validation = createValidationPipe();

  constructor(private readonly env: Env) {}

  transform(body: unknown): Promise<OrderRequest> {
    // A missing body is checked as an empty one, so every field is reported.
    return this.env.EVAL_MODE
      ? this.validation.transform(normaliseEvalOrder(body ?? {}), {
          type: 'body',
          metatype: EvalCreateOrderDto,
        })
      : this.validation.transform(body ?? {}, { type: 'body', metatype: CreateOrderDto });
  }
}
