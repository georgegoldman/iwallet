import { Body, Controller, Get, Post } from '@nestjs/common';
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

  @Post('configure-key')
  async configureKey(@Body() body: { apiKey?: string }) {
    requireUser();
    return this.liveVoice.configureLocalApiKey(String(body?.apiKey || ''));
  }
}
