import { Body, Controller, Get, Header, HttpCode, Post } from '@nestjs/common';
import { Public } from '../auth/auth.guard.js';
import { requireUser } from '../auth/user-context.js';
import { LiveVoiceService } from './live-voice.service.js';

@Controller('api/live-voice')
export class LiveVoiceController {
  constructor(private readonly liveVoice: LiveVoiceService) {}

  @Public()
  @Get('status')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  status() {
    return this.liveVoice.getStatus();
  }

  @Get('persona')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  async getPersona() {
    const user = requireUser();
    return this.liveVoice.getUserPersona(user);
  }

  @Post('persona')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
  @Header('Pragma', 'no-cache')
  async savePersona(@Body() body: Record<string, any>) {
    const user = requireUser();
    return this.liveVoice.saveUserPersona(user, body || {});
  }
}
