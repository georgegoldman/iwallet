import { Controller, Get } from '@nestjs/common';
import { Public } from '../auth/auth.guard.js';
import { LiveVoiceService } from './live-voice.service.js';

@Controller('api/live-voice')
export class LiveVoiceController {
  constructor(private readonly liveVoice: LiveVoiceService) {}

  @Public()
  @Get('status')
  status() {
    return this.liveVoice.getStatus();
  }
}
