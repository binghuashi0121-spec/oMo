'use strict';

// Read-only adapter for the existing AdminApi order and finance views.
// The simulated amounts are never included in verified business totals.
const { assert, VEHICLE } = require('./simulation');
const iso = ms => ms == null ? undefined : new Date(ms).toISOString();
const category = { dataCategory: 'test', isDemo: true, categoryReason: '本机演练 · 不计入经营数据' };
const totals = test => ({ business: 0, test, unverified: 0, acceptance: 0 });
function asOrder(sim, trip) {
  const { fee } = sim.viewOrder(trip);
  const phase = trip.phase;
  const status = ({waiting:'waiting_pickup', completed:'completed', cancelled:'cancelled'})[phase] || 'active';
  return {
    ...category, id: trip.id, orderNo: trip.id, scenicAreaId: sim.seed.site, vehicleId: VEHICLE,
    vehicleNo: VEHICLE, userMasked: '本地游客', status, phase, startAt: iso(trip.startAt),
    endAt: iso(trip.endAt), createdAt: iso(trip.createdAt), distanceKm: trip.meters / 1000,
    durationMinutes: Math.ceil((fee?.durationMs ?? 0) / 60000),
    originalAmountCents: fee?.total ?? 0, effectiveAmountCents: fee?.total ?? 0, noteCount: 0, notes: [],
    tripProgress: {
      isTempParking: phase === 'parked', parkingStartedAt: phase === 'parked' ? iso(trip.sessions.at(-1).startAt) : null,
      parkingSeconds: Math.floor((fee?.parkingMs ?? 0) / 1000), distanceMeters: trip.meters,
      checkedAt: iso(sim.now), reportedAt: iso(sim.last?.at) || null
    }
  };
}
function asSettlement(sim, trip) {
  const s = trip.settlement;
  return { ...category, id:s.id, orderId:trip.id, orderNo:trip.id, scenicAreaId:sim.seed.site,
    fare:{ timeCents:s.time, distanceCents:s.distance, parkingCents:s.parking }, simulationPaidCents:s.paid,
    originalAmountCents:s.total, adjustmentAmountCents:0, effectiveAmountCents:s.total,
    paymentStatus:'demo_paid', paymentProvider:'demo', settledAt:iso(trip.endAt), adjustments:[] };
}
function adminRead(sim, path, query) {
  const area = query.get('scenicAreaId');
  const site = sim.seed.site;
  const allowed = (!area || area === site || area === 'all') && ['all', 'test', null].includes(query.get('dataCategory'));
  const rows = allowed ? sim.orders.slice().reverse() : [];
  const list = entries => {
    const keyword = query.get('keyword')?.trim().toLowerCase() || '';
    const status = query.get('status');
    const match = entries.filter(x=>(!status || x.status === status) &&
      (!keyword || (x.orderNo + ' ' + VEHICLE + ' 本地游客').toLowerCase().includes(keyword)));
    const page = Math.max(1,parseInt(query.get('page'),10)||1);
    const pageSize = Math.min(100,Math.max(1,parseInt(query.get('pageSize'),10)||10));
    return { page, pageSize, items:match.slice((page-1)*pageSize,page*pageSize), total:match.length,
      categoryTotals:totals(match.length), categoryAmounts:totals(match.reduce((sum,x)=>sum+x.effectiveAmountCents,0)) };
  };
  if(path === '/scenic-areas') return [{ ...category, id:site, name:sim.site.name,shortName:sim.site.name,status:'active',
    centerGcj02:sim.site.points[0],zoom:17, routeGeoJson:{type:'FeatureCollection',features:[{
      type:'Feature',properties:{},geometry:{type:'LineString',coordinates:sim.site.points.map(p=>[p.longitude,p.latitude])}
    }]} }];
  if(path === '/map/vehicles') {
    const p = sim.last;
    return allowed ? [{ ...category, id:VEHICLE, vehicleNo:VEHICLE,scenicAreaId:site,activeOrderId:sim.active?.id,
      status:sim.faults.offline?'offline':sim.unsafe?'fault':sim.active?'active':sim.mayPickUp?'available':p.battery<=10?'low_battery':'unavailable',
      positionGcj02:p.point,heartbeatAt:iso(p.at), batteryPercent:p.battery, speedKph:p.speed,
      tripProgress:sim.active?asOrder(sim,sim.active).tripProgress:undefined }] : [];
  }
  if(path === '/orders') return list(rows.map(x=>asOrder(sim,x)));
  if(path.startsWith('/orders/')) {
    const trip=rows.find(x=>'/orders/'+x.id===path);
    assert(trip,'订单不在本次演练内',404);
    return asOrder(sim,trip);
  }
  const settlements=rows.filter(x=>x.settlement).map(x=>asSettlement(sim,x));
  if(path === '/finance/settlements') return list(settlements);
  if(path.startsWith('/finance/settlements/')) {
    const item=settlements.find(x=>'/finance/settlements/'+x.id===path);
    assert(item,'没有该笔本地结算',404);
    return item;
  }
  if(path === '/finance/summary') return { originalAmountCents:0, adjustmentAmountCents:0,
    effectiveAmountCents:0,settlementCount:0,trend:[],categoryTotals:totals(settlements.length),
    categoryAmounts:totals(settlements.reduce((s,x)=>s+x.effectiveAmountCents,0)) };
  assert(false,'当前入口只支持本机演练查询',404);
}
module.exports={adminRead};
