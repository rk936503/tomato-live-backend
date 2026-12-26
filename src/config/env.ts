import 'reflect-metadata';
import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

/** Every setting the app reads. Inject this class instead of using process.env. */
export class Env {
  @IsIn(['development', 'test', 'production'])
  NODE_ENV: 'development' | 'test' | 'production' = 'development';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number = 3000;

  @Matches(/^postgres(ql)?:\/\//, { message: 'DATABASE_URL must be a postgresql:// URL' })
  DATABASE_URL!: string;

  @Matches(/^rediss?:\/\//, { message: 'REDIS_URL must be a redis:// or rediss:// URL' })
  REDIS_URL!: string;

  @IsString()
  @MinLength(32)
  JWT_SECRET!: string;

  @IsString()
  @MinLength(8)
  WEBHOOK_SECRET!: string;

  // Parsed by hand because Boolean("false") is true.
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean({ message: 'EVAL_MODE must be "true" or "false"' })
  EVAL_MODE: boolean = false;

  /** How far from the restaurant to look for riders. */
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(100)
  DISPATCH_RADIUS_KM: number = 5;

  /** Groq API key. Without it, support answers come from the fallback. */
  @IsOptional()
  @IsString()
  LLM_API_KEY?: string;

  /** A Groq model that supports tool calling. */
  @IsString()
  LLM_MODEL: string = 'openai/gpt-oss-120b';
}

/** Validates settings at startup. Errors name the setting but never print its value. */
export function loadEnv(source: NodeJS.ProcessEnv): Env {
  const known: Record<string, string> = {};
  for (const key of [
    'NODE_ENV',
    'PORT',
    'DATABASE_URL',
    'REDIS_URL',
    'JWT_SECRET',
    'WEBHOOK_SECRET',
    'EVAL_MODE',
    'DISPATCH_RADIUS_KM',
    'LLM_API_KEY',
    'LLM_MODEL',
  ]) {
    const value = source[key];
    // An empty line in .env ("LLM_API_KEY=") means "not set".
    if (value !== undefined && value !== '') known[key] = value;
  }

  const env = plainToInstance(Env, known, { exposeDefaultValues: true });
  const errors = validateSync(env);
  if (errors.length > 0) {
    const problems = errors.flatMap((e) => Object.values(e.constraints ?? {}));
    throw new Error(`Invalid environment configuration:\n- ${problems.join('\n- ')}`);
  }
  return env;
}
