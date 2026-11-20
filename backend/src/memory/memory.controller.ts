import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Param,
  Post,
} from '@nestjs/common';
import { requireUser } from '../auth/user-context.js';
import { MemoryService } from './memory.service.js';

@Controller('api/memory')
export class MemoryController {
  constructor(private readonly memory: MemoryService) {}

  @Get()
  async getMemorySnapshot() {
    try {
      const user = requireUser();
      const snapshot = await this.memory.getSnapshot(user);
      return {
        ok: true,
        ...snapshot,
        counts: {
          facts: snapshot.facts.length,
          semanticMemories: snapshot.semanticMemories.length,
        },
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  @Post('facts')
  @HttpCode(200)
  async addFact(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const factKey = String(body?.factKey || '').trim();
      const factValue = String(body?.factValue || '').trim();
      if (!factKey || !factValue) {
        throw new HttpException({ ok: false, error: 'factKey and factValue are required.' }, 400);
      }
      const res = await this.memory.addManualFact(user, {
        category: body?.category ? String(body.category) : 'general',
        factKey,
        factValue,
        importance: body?.importance !== undefined ? Number(body.importance) : 4,
        pinned: body?.pinned !== undefined ? Boolean(body.pinned) : true,
        semanticContext: body?.semanticContext ? String(body.semanticContext) : null,
      });
      return { ok: true, ...res };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  @Post('ingest-file')
  @HttpCode(200)
  async ingestFile(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const fileName = String(body?.fileName || '').trim();
      const content = typeof body?.content === 'string' ? body.content : '';
      if (!fileName || !content.trim()) {
        throw new HttpException(
          { ok: false, error: 'fileName and non-empty text content are required.' },
          400
        );
      }
      const res = await this.memory.ingestUploadedDocument(user, { fileName, content });
      return { ok: true, ...res };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  @Post('search')
  @HttpCode(200)
  async searchMemory(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const query = String(body?.query || '').trim();
      const res = await this.memory.search(user, {
        query,
        category: body?.category,
        memoryType: body?.memoryType,
        limit: body?.limit !== undefined ? Number(body.limit) : 10,
      });
      return { ok: true, ...res };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  @Delete('facts/:id')
  async deleteFact(@Param('id') idParam: string) {
    try {
      const user = requireUser();
      const numericId = Number(idParam);
      const res = Number.isFinite(numericId)
        ? await this.memory.deleteFact(user, { id: numericId })
        : await this.memory.deleteFact(user, { factKey: idParam });
      return { ok: true, ...res };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  @Delete('semantic/:id')
  async deleteSemantic(@Param('id') idParam: string) {
    try {
      const user = requireUser();
      const numericId = Number(idParam);
      if (!Number.isFinite(numericId)) {
        throw new HttpException({ ok: false, error: 'Invalid semantic memory ID.' }, 400);
      }
      const res = await this.memory.deleteSemanticMemory(user, numericId);
      return { ok: true, ...res };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  @Delete('clear')
  async clearAllMemory() {
    try {
      const user = requireUser();
      const res = await this.memory.clearAllForActiveAgent(user);
      return { ok: true, ...res };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }
}
