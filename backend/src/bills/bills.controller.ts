import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { requireUser } from '../auth/user-context.js';
import { BillsService, buildObligationExecutionPrompt } from './bills.service.js';
import type {
  CreateObligationInput,
  ObligationAsset,
  UpdateObligationInput,
} from './bills.types.js';

@Controller('api/bills')
@UseGuards(AuthGuard)
export class BillsController {
  constructor(private readonly bills: BillsService) {}

  @Get()
  async list() {
    const user = requireUser();
    const result = await this.bills.listObligations(user);
    return {
      ok: true,
      obligations: result.obligations.map((ob) => ({
        ...ob,
        executionPrompt: buildObligationExecutionPrompt(ob),
      })),
      summary: result.summary,
    };
  }

  @Post()
  async create(@Body() body: CreateObligationInput) {
    const user = requireUser();
    try {
      const obligation = await this.bills.createObligation(user, body);
      return {
        ok: true,
        obligation: {
          ...obligation,
          executionPrompt: buildObligationExecutionPrompt(obligation),
        },
      };
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: UpdateObligationInput) {
    const user = requireUser();
    try {
      const obligation = await this.bills.updateObligation(user, id, body);
      return {
        ok: true,
        obligation: {
          ...obligation,
          executionPrompt: buildObligationExecutionPrompt(obligation),
        },
      };
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post(':id/draft')
  async draftNow(@Param('id') id: string) {
    const user = requireUser();
    try {
      const obligation = await this.bills.draftNow(user, id);
      return {
        ok: true,
        obligation: {
          ...obligation,
          executionPrompt: buildObligationExecutionPrompt(obligation),
        },
      };
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post(':id/settle')
  async settle(@Param('id') id: string, @Body() body?: { txHash?: string; note?: string }) {
    const user = requireUser();
    try {
      const obligation = await this.bills.markSettled(user, id, body);
      return {
        ok: true,
        obligation: {
          ...obligation,
          executionPrompt: buildObligationExecutionPrompt(obligation),
        },
      };
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }

  @Post('incoming-check')
  async simulateIncomingCheck(@Body() body: { amount: number; asset?: ObligationAsset }) {
    const user = requireUser();
    const amount = Number(body?.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Provide a positive deposit amount to draft against.');
    }
    const outcome = await this.bills.simulateIncomingFundsForUser(user, {
      amount,
      asset: body.asset,
    });
    const refreshed = await this.bills.listObligations(user);
    return {
      ok: true,
      outcome,
      obligations: refreshed.obligations.map((ob) => ({
        ...ob,
        executionPrompt: buildObligationExecutionPrompt(ob),
      })),
      summary: refreshed.summary,
    };
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    const user = requireUser();
    try {
      const res = await this.bills.deleteObligation(user, id);
      return { ok: true, ...res };
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
  }
}
