import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ParkModule } from './park.module';
import { EventLeases } from './event-leases';
import { dueEvents, EventWorker, refreshView, ScanDatabase } from './event-worker';
import { SimulationFeed } from './simulation-feed';
import { ResolveIdentity, SessionDirectory } from './sessions';
import { assertScope, checkDatabase, CloudSimulationStore, Scope } from './simulation-store';

// The operator supplies approved server-side adapters. No implicit SDK login,
// .env, desktop identity, seed data, public token exchange or HTTP feed route.
export async function startParkServer(options:{
  database:ScanDatabase; scope:Scope; resolve:ResolveIdentity; port?:0|18101;
}) {
  const {database,resolve,port=18101}=options;
  if(!database || typeof database.command?.lte!=='function' || typeof database.collection!=='function' ||
    typeof database.runTransaction!=='function'||(port!==18101 && port!==0))
    throw new Error('缺少独立服务所需的适配器或监听参数无效');
  checkDatabase(database);
  const scope=Object.freeze({scene:options.scope.scene,scenicAreaId:options.scope.scenicAreaId});
  assertScope(scope);
  const store=new CloudSimulationStore(database);
  const sessions=new SessionDirectory(store,scope,resolve);
  const app=await NestFactory.create<NestExpressApplication>(ParkModule.register(store,sessions.lookup),
    {logger:false,abortOnError:false,bodyParser:false,cors:false});
  const worker=new EventWorker(scope,app.get(EventLeases),dueEvents(database),refreshView(store));
  try {
    app.disable('x-powered-by');
    app.useBodyParser('json',{limit:'4kb',inflate:false,strict:true});
    await app.listen(port,'127.0.0.1');
    worker.start(()=>console.warn('演练视图刷新异常，请核查任务状态'));
    const feed=app.get(SimulationFeed);
    return {server:app.getHttpServer(),sessions,
      record:(s:Parameters<SimulationFeed['record']>[1])=>feed.record(scope,s),
      async close(){await worker.stop();await app.close();}};
  } catch(error) {
    await worker.stop();
    await app.close();
    throw error;
  }
}
