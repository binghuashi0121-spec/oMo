import { BadRequestException, Controller, ForbiddenException, Get, Header, Inject, NotFoundException, Param, Query, Req } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import type { Request } from 'express';
import { HistoricalOrdersRepository } from '../database/historical-orders.repository';

const calendarDate = /^\d{4}-\d{2}-\d{2}$/;

class HistoricalOrderQueryDto {
  @IsOptional() @IsString() @MaxLength(80) keyword?: string;
  @IsOptional() @IsString() @MaxLength(128) scenicAreaId?: string;
  @IsOptional() @Matches(calendarDate) @IsDateString({ strict: true }) from?: string;
  @IsOptional() @Matches(calendarDate) @IsDateString({ strict: true }) to?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(Math.floor(Number.MAX_SAFE_INTEGER / 100)) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;
}

function requireSuperAdmin(req: Request) {
  if (req.adminUser?.role !== 'super_admin') throw new ForbiddenException('当前账号无权查看历史订单');
}

@Controller('historical-orders')
export class HistoricalOrdersController {
  constructor(@Inject(HistoricalOrdersRepository) private readonly repository: HistoricalOrdersRepository) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Query() query: HistoricalOrderQueryDto, @Req() req: Request) {
    requireSuperAdmin(req);
    const { from, to, ...filters } = query;
    if (from && to && from > to) throw new BadRequestException('开始日期不能晚于结束日期');
    return this.repository.list({
      ...filters,
      fromEndAt: from ? new Date(`${from}T00:00:00.000+08:00`).toISOString() : undefined,
      toEndAt: to ? new Date(`${to}T23:59:59.999+08:00`).toISOString() : undefined,
    });
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  async detail(@Param('id') id: string, @Req() req: Request) {
    requireSuperAdmin(req);
    if (id.length > 128) throw new BadRequestException('历史订单标识过长');
    const order = await this.repository.find(id);
    if (!order) throw new NotFoundException('历史订单不存在');
    return order;
  }
}
