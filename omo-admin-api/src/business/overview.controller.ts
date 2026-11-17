import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { resolveScenicScope } from '../common/scope';
import { OverviewService } from './overview.service';
import { ScenicQueryDto } from './admin.dto';

@Controller()
export class OverviewController {
  constructor(@Inject(OverviewService) private readonly overview: OverviewService) {}

  @Get('overview')
  summary(@Query() query: ScenicQueryDto, @Req() req: Request) {
    return this.overview.summary(resolveScenicScope(req.scenicScope, query.scenicAreaId, true), query.dataScope, query.dataCategory);
  }
}
