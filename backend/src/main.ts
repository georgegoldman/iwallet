import './bootstrap-env.js';
import 'reflect-metadata';
import zlib from 'node:zlib';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { AuthService } from './auth/auth.service.js';
import { createAuthMiddleware } from './auth/auth.middleware.js';
import { installProcessErrorTelemetry } from './common/error-telemetry.js';
import { GlobalErrorFilter } from './common/global-error.filter.js';
import { LiveVoiceService } from './live-voice/live-voice.service.js';
import { VaultEventsGateway } from './vault-worker/vault-events.gateway.js';
import {
  CORS_ORIGINS,
  CORS_ORIGIN_SUFFIXES,
  NODE_ENV,
  PORT,
} from './utils/constants.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });

  // CORS: only the configured web origins (CORS_ORIGINS, comma separated). Requests without an Origin
  // header (server-to-server, curl, agents) are not subject to CORS and still need a session token.
  const allowedOrigins = CORS_ORIGINS;
  const allowedOriginSuffixes = CORS_ORIGIN_SUFFIXES;
  const isAllowedOriginSuffix = (origin: string) => {
    if (allowedOriginSuffixes.length === 0) return false;
    try {
      const url = new URL(origin);
      if (url.protocol !== 'https:') return false;
      const host = url.hostname.toLowerCase();
      return allowedOriginSuffixes.some((suffix) =>
        suffix.startsWith('.')
          ? host.endsWith(suffix)
          : host === suffix || host.endsWith(`.${suffix}`)
      );
    } catch {
      return false;
    }
  };
  const isAllowedDevTunnel = (origin: string) =>
    NODE_ENV !== 'production' &&
    /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.(trycloudflare\.com|ngrok-free\.app|ngrok\.io)$/i.test(
      origin
    );
  app.enableCors({
    origin: (origin, cb) =>
      cb(
        null,
        !origin ||
          allowedOrigins.includes(origin) ||
          isAllowedOriginSuffix(origin) ||
          isAllowedDevTunnel(origin)
      ),
    methods: 'GET, POST, DELETE, OPTIONS',
    allowedHeaders: 'Content-Type, Authorization, X-Session-Id',
    credentials: true,
    maxAge: 600,
  });

  // Standard production HTTP security headers + non-blocking async gzip compression for large JSON sync payloads
  app.use((req: any, res: any, next: any) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    const acceptEncoding = String(req.headers?.['accept-encoding'] || '').toLowerCase();
    if (acceptEncoding.includes('gzip') && typeof res.json === 'function') {
      const origJson = res.json.bind(res);
      res.json = (body: any) => {
        if (res.headersSent || res.getHeader('Content-Encoding')) {
          return origJson(body);
        }
        try {
          const jsonStr = JSON.stringify(body);
          if (typeof jsonStr === 'string' && jsonStr.length >= 1024) {
            const payloadBuf = Buffer.from(jsonStr, 'utf8');
            zlib.gzip(payloadBuf, { level: 6 }, (err, gz) => {
              if (res.headersSent || res.writableEnded) return;
              if (err || !gz) {
                origJson(body);
                return;
              }
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.setHeader('Content-Encoding', 'gzip');
              res.vary?.('Accept-Encoding');
              res.setHeader('Content-Length', String(gz.length));
              res.send(gz);
            });
            return res;
          }
        } catch {
          // Fall back to standard Express JSON serializer on any unexpected edge case
        }
        return origJson(body);
      };
    }
    next();
  });

  // Accept JSON regardless of the Content-Type header (matches the legacy raw http handler)
  app.useBodyParser('json', { limit: '20mb', type: () => true });
  installProcessErrorTelemetry();
  app.useGlobalFilters(new GlobalErrorFilter());

  // Per-request identity: verify the caller's Google ID token and run the request in their context
  app.use(createAuthMiddleware(app.get(AuthService)));

  // Graceful shutdown on SIGINT/SIGTERM (closes the MCP client via OnModuleDestroy)
  app.enableShutdownHooks();

  // Attach authenticated Gemini Live <-> OpenAI Tool WebSocket upgrade handler (/ws/live-voice)
  app.get(LiveVoiceService).attachUpgradeHandler(app.getHttpServer());
  // Attach authenticated real-time Vault Bag Event & Balance WebSocket (/ws/vault-events)
  app.get(VaultEventsGateway).attachUpgradeHandler(app.getHttpServer());

  // Prevent spurious keep-alive socket resets behind reverse proxies under concurrent load
  const httpServer = app.getHttpServer();
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;

  await app.listen(PORT, '0.0.0.0');
  console.log(`\n🌐 iWallet Voice Command Studio live at: \x1b[36mhttp://localhost:${PORT}\x1b[0m`);
  console.log('   Open this URL in Chrome/Edge/Brave to talk to your Sui Agent with voice!\n');
}

await bootstrap().catch((err) => {
  console.error('[Bootstrap] Fatal startup error:', err);
  process.exit(1);
});
