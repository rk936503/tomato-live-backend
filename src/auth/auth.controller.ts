import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiErrors } from '../common/api-errors.decorator';
import { RateLimit } from '../common/rate-limit';
import { Public } from './auth.decorators';
import { AuthService } from './auth.service';
import { LoginDto, RegisterDto, SessionDto } from './dto/auth.dto';

@ApiTags('Auth')
@Public()
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @ApiOperation({ summary: 'Create a customer, restaurant or rider account' })
  @ApiCreatedResponse({ type: SessionDto })
  @ApiErrors(400, 409)
  register(@Body() body: RegisterDto): Promise<SessionDto> {
    return this.auth.register(body);
  }

  @Post('login')
  @RateLimit(10, 'email') // slows down password guessing
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Exchange an email and password for a token' })
  @ApiOkResponse({ type: SessionDto })
  @ApiErrors(400, 401, 429)
  login(@Body() body: LoginDto): Promise<SessionDto> {
    return this.auth.login(body);
  }
}
