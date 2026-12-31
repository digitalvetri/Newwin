import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import { attendanceCorrection, attendanceRules, checkRequest, holidayRequest, monthSchema } from '@newwin/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { Ctx, CurrentPrincipal, RequirePermission, type Principal, type RequestContext } from '../../common/access';
import { todayIst } from '../../common/dates';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { AttendanceService } from './attendance.service';

const monthQuery = z.object({ month: monthSchema.optional(), user_id: z.uuid().optional() });
const thisMonth = () => todayIst().slice(0, 7);
const dayParam = new ZodPipe(z.iso.date('Choose a date'));

/** NEWWIN_FINAL C-13. Everyone sees their own; the rest needs its own right. */
@Controller('attendance')
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @Get()
  @RequirePermission('attendance.read')
  async month(@CurrentPrincipal() p: Principal, @Query(new ZodPipe(monthQuery)) q: z.infer<typeof monthQuery>) {
    return { data: await this.attendance.month(p, q.month ?? thisMonth(), q.user_id) };
  }

  @Get('me')
  @RequirePermission('attendance.check')
  async mine(@CurrentPrincipal() p: Principal) {
    return { data: await this.attendance.mine(p) };
  }

  @Post('check-in')
  @RequirePermission('attendance.check')
  @HttpCode(200)
  async checkIn(@Ctx() ctx: RequestContext, @Body(new ZodPipe(checkRequest)) b: z.infer<typeof checkRequest>) {
    return { data: await this.attendance.checkIn(ctx, b) };
  }

  @Post('check-out')
  @RequirePermission('attendance.check')
  @HttpCode(200)
  async checkOut(@Ctx() ctx: RequestContext, @Body(new ZodPipe(checkRequest)) b: z.infer<typeof checkRequest>) {
    return { data: await this.attendance.checkOut(ctx, b) };
  }

  @Get('today')
  @RequirePermission('attendance.all')
  async today() {
    return { data: await this.attendance.today() };
  }

  @Get('export')
  @RequirePermission('attendance.all')
  async excel(@Ctx() ctx: RequestContext, @Query(new ZodPipe(monthQuery)) q: z.infer<typeof monthQuery>, @Res() res: Response) {
    const month = q.month ?? thisMonth();
    const bytes = await this.attendance.excel(ctx, month);
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="attendance-${month}.xlsx"`, 'Cache-Control': 'no-store' }).send(bytes);
  }

  @Get('rules')
  @RequirePermission('attendance.read')
  async rules() {
    const year = thisMonth().slice(0, 4);
    return { data: { current: (await this.attendance.rules()).at(-1) ?? null, holidays: await this.attendance.holidays(`${year}-01-01`, `${Number(year) + 1}-12-31`) } };
  }

  @Put('rules')
  @RequirePermission('attendance.correct')
  async setRules(@Ctx() ctx: RequestContext, @Body(new ZodPipe(attendanceRules)) b: z.infer<typeof attendanceRules>) {
    return { data: await this.attendance.setRules(ctx, b) };
  }

  @Post('holidays')
  @RequirePermission('attendance.correct')
  async addHoliday(@Ctx() ctx: RequestContext, @Body(new ZodPipe(holidayRequest)) b: z.infer<typeof holidayRequest>) {
    return { data: await this.attendance.addHoliday(ctx, b) };
  }

  @Delete('holidays/:id')
  @RequirePermission('attendance.correct')
  async removeHoliday(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.attendance.removeHoliday(ctx, id) };
  }

  @Put(':userId/:date')
  @RequirePermission('attendance.correct')
  async correct(@Ctx() ctx: RequestContext, @Param('userId', UuidParam) userId: string, @Param('date', dayParam) date: string, @Body(new ZodPipe(attendanceCorrection)) b: z.infer<typeof attendanceCorrection>) {
    return { data: await this.attendance.correct(ctx, userId, date, b) };
  }
}
