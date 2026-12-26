import {
  Body,
  CanActivate,
  Controller,
  HttpStatus,
  Injectable,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/auth.decorators';
import { ApiErrors } from '../common/api-errors.decorator';
import { AppException } from '../common/app.exception';
import { Env } from '../config/env';
import { ActorsDto, CreateActorsDto } from './eval.dto';
import { EvalService } from './eval.service';

/** With EVAL_MODE=false the route answers as if it did not exist. */
@Injectable()
export class EvalModeGuard implements CanActivate {
  constructor(private readonly env: Env) {}

  canActivate(): boolean {
    if (this.env.EVAL_MODE) return true;
    throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Not found');
  }
}

@ApiTags('Evaluation')
@Public()
@UseGuards(EvalModeGuard)
@Controller('eval')
export class EvalController {
  constructor(private readonly evaluation: EvalService) {}

  @Post('actors')
  @ApiOperation({
    summary: 'Create test actors (EVAL_MODE=true only)',
    description:
      'Needs no token. Restaurants are placed exactly at "near" and have a menu. Riders start ' +
      'online within 2 km and go offline after 60 seconds without a ping. Never creates admins.',
  })
  @ApiCreatedResponse({ type: ActorsDto })
  @ApiErrors(400, 404)
  createActors(@Body() body: CreateActorsDto): Promise<ActorsDto> {
    return this.evaluation.createActors(body);
  }
}
