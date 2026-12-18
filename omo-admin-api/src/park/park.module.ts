import { Body, Controller, DynamicModule, Get, Header, Headers, HttpCode, Inject, Module,
  Param, Post, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ParkService } from './park.service';
import { SessionLookup } from './sessions';
import { ParkStore } from './simulation-store';
import { EventLeases } from './event-leases';
import { SimulationFeed } from './simulation-feed';

// Only an external trusted exchange can issue a short-lived capability after
// verifying WeChat / admin identity and scene membership. No session issuance
// endpoint, cookie fallback, caller-specified role or dev-mode bypass here.
export type { SessionLookup } from './sessions';
const LOOKUP=Symbol('park verified session lookup');

@Controller('park/v1')
class ParkController {
  constructor(@Inject(LOOKUP) private readonly lookup:SessionLookup,
    @Inject(ParkService) private readonly core:ParkService) {}

  private async authenticate(header:string|undefined){
    const match=typeof header==='string' && /^Bearer ([a-zA-Z0-9_-]{43,128})$/.exec(header);
    if(!match) throw new UnauthorizedException('演练会话无效');
    const digest=createHash('sha256').update(match[1]).digest('hex');
    let session;
    try{ session=await this.lookup(digest); }
    catch{ throw new ServiceUnavailableException('暂时无法核验演练会话'); }
    if(!session) throw new UnauthorizedException('演练会话无效');
    return session;
  }

  @Get('vehicles/:id') @Header('Cache-Control','no-store')
  async read(@Headers('authorization') auth:string,@Param('id') id:string) {
    return this.core.state(await this.authenticate(auth),id);
  }
  @Get('orders/:id') @Header('Cache-Control','no-store')
  async order(@Headers('authorization') auth:string,@Param('id') id:string) {
    return this.core.order(await this.authenticate(auth),id);
  }
  @Get('orders/:id/evidence') @Header('Cache-Control','no-store')
  async evidence(@Headers('authorization') auth:string,@Param('id') id:string) {
    return this.core.order(await this.authenticate(auth),id,true);
  }
  @Post('clock/step') @HttpCode(200) @Header('Cache-Control','no-store')
  async step(@Headers('authorization') auth:string,@Body() body:unknown) {
    return this.core.step(await this.authenticate(auth),body);
  }
  @Post('vehicles/:id/actions') @HttpCode(200) @Header('Cache-Control','no-store')
  async apply(@Headers('authorization') auth:string,@Param('id') id:string,@Body() body:unknown){
    return this.core.execute(await this.authenticate(auth),id,body);
  }
}

// Explicit composition only. Never import into AppModule or load default
// credentials. The worker has no HTTP endpoint and no message transport.
@Module({})
export class ParkModule {
  static register(store:ParkStore, lookup:SessionLookup):DynamicModule {
    if(!store || typeof store.atomic!=='function' || typeof lookup!=='function')
      throw new Error('缺少独立演练数据源或可信会话查验器');
    return {
      module:ParkModule, controllers:[ParkController],
      providers:[
        {provide:LOOKUP,useValue:lookup},
        {provide:ParkService,useFactory:()=>new ParkService(store)},
        {provide:EventLeases,useFactory:()=>new EventLeases(store)},
        {provide:SimulationFeed,useFactory:()=>new SimulationFeed(store)},
      ],
      exports:[EventLeases,SimulationFeed],
    };
  }
}
