import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { Public } from '../auth/auth.guard.js';
import { requireUser } from '../auth/user-context.js';
import { LiveVoiceService } from './live-voice.service.js';

@Controller('api/live-voice')
export class LiveVoiceController {
  constructor(private readonly liveVoice: LiveVoiceService) {}

  @Public()
  @Get('status')
  status() {
    return this.liveVoice.getStatus();
  }

  @Get('persona')
  async getPersona() {
    const user = requireUser();
    return this.liveVoice.getUserPersona(user);
  }

  @Post('persona')
  @HttpCode(200)
  async savePersona(@Body() body: Record<string, any>) {
    const user = requireUser();
    return this.liveVoice.saveUserPersona(user, body || {});
  }
}
