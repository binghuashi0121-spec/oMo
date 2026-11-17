import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RepositoryService } from '../database/repository.service';
import { resolveScenicScope } from '../common/scope';
import { DataScopeQueryDto, ScenicQueryDto } from './admin.dto';
@Controller()
export class ScenicController {
  constructor(@Inject(RepositoryService) private readonly repository: RepositoryService) {}
  @Get('scenic-areas') async list(@Query() query: DataScopeQueryDto, @Req() req: Request) { const rows = await this.repository.listScenicAreas(query.dataScope, query.dataCategory); return rows.filter(item => req.adminUser?.role === 'super_admin' || !req.scenicScope || req.scenicScope === 'all' || item.id === req.scenicScope); }
  @Get('map/vehicles') async vehicles(@Query() query: ScenicQueryDto, @Req() req: Request) { const scope = resolveScenicScope(req.scenicScope, query.scenicAreaId, false); return this.repository.listVehicles(scope, query.dataScope, query.dataCategory); }
}
