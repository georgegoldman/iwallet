import { Controller, Get, Header } from '@nestjs/common';
import { Public } from '../auth/auth.guard.js';
import { getVoiceWebUiHtml } from './voice-ui.js';

@Controller()
export class UiController {
  @Public()
  @Get('health')
  health() {
    return {
      ok: true,
      service: 'iwallet-backend',
      timestamp: new Date().toISOString(),
    };
  }

  /** Serve the Voice Agent Web UI (static page; the API calls it makes need a signed-in user) */
  @Public()
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  index(): string {
    return getVoiceWebUiHtml();
  }
}
