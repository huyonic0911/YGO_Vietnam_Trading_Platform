import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { loadEnv } from '../../config/env';
import { UsersModule } from '../users/users.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { MfaService } from './mfa.service';
import { OAuthController } from './oauth/oauth.controller';
import { OAUTH_FETCH, OAuthService } from './oauth/oauth.service';
import { LoginThrottleService } from './login-throttle.service';
import { PasswordService } from './password.service';
import { TURNSTILE_FETCH, TurnstileService } from './turnstile.service';

@Module({
  imports: [UsersModule, JwtModule.register({ secret: loadEnv().JWT_SECRET, signOptions: { algorithm: 'HS256' }, verifyOptions: { algorithms: ['HS256'] } })],
  controllers: [AuthController, OAuthController],
  providers: [AuthService, MfaService, OAuthService, { provide: OAUTH_FETCH, useValue: fetch }, PasswordService, JwtAuthGuard, LoginThrottleService, TurnstileService, { provide: TURNSTILE_FETCH, useValue: fetch }],
  exports: [JwtAuthGuard, JwtModule, UsersModule, AuthService, MfaService],
})
export class AuthModule {}
