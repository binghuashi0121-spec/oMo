const { createHash } = require('node:crypto');
const { runTransaction } = require('./transactionDb');
const { parkingCharges, PRICING_VERSION } = require('./tripPricing');
const billing = require('./billingEvidence');
const { acceptanceLimits, acceptancePolicy, KIND: ACCEPTANCE_KIND, reference } = require('./paymentAcceptance');

const RULES_VERSION = 'deposit200-cap200-v1';
const DEPOSIT_FEN = 20000;
const TIMEOUT_MS = 10 * 60 * 1000;
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 28);
const row = result => Array.isArray(result?.data) ? result.data[0] || null : result?.data || null;
const error = (code, message = code) => Object.assign(new Error(message), { code });
async function read(db, name, id) {
  try { const value = row(await db.collection(name).doc(id).get()); return value ? { ...value, _id: id } : null; }
  catch (err) { if (/document.*(?:not exist|not found)|DATABASE_DOCUMENT_NOT_EXIST/i.test(`${err.code} ${err.message}`)) return null; throw err; }
}
function vehicleUsable(v, now) {
  const status = v?.runtimeStatus || v?.statusInfo?.status || v?.status;
  const report = Number(v?.lastReportAt || v?.statusInfo?.timestamp || 0);
  const lat = Number(v?.lat ?? v?.latitude), lng = Number(v?.lng ?? v?.longitude);
  const positioned = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  return Boolean(v && positioned && !v.simulation && !v.paymentHold && !v.faultCode &&
    !['faulty', 'maintenance', 'offline', 'in_use'].includes(status) && report > 0 && now - report <= 60000 && report - now <= 5000);
}
function settlementAmounts(trip, runtime, now) {
  const start = new Date(trip.startTime).getTime();
  if (trip.startTime == null || !Number.isSafeInteger(now) || !Number.isFinite(start) || start > now || !Number.isFinite(runtime.trustedDistanceMeters) || runtime.trustedDistanceMeters < 0 || runtime.mileageInvalid) throw error('PAYMENT_MILEAGE_UNVERIFIED', '服务端里程待核验，暂不能自动结算');
  const minutes = Math.ceil((now - start) / 60000);
  const timeFen = minutes * 50;
  const distanceFen = 1000 + Math.ceil(Math.max(0, runtime.trustedDistanceMeters - 1500) / 1000) * 500;
  const sessions = billing.parkingInputs(runtime, start, now);
  const parkingFen = Math.round(parkingCharges({ parkingSessions: sessions, isTempParking: false }, now).amount * 100);
  const rawFen = timeFen + distanceFen + parkingFen;
  if (!Number.isSafeInteger(rawFen)) throw error('PAYMENT_AMOUNT_INVALID');
  const totalFen = Math.min(DEPOSIT_FEN, rawFen);
  return { minutes, timeFen, distanceFen, parkingFen, rawFen, totalFen, capDiscountFen: rawFen - totalFen, refundFen: DEPOSIT_FEN - totalFen, extraPayFen: 0 };
}

function createPaymentService({ db, provider, env = process.env, now = Date.now, isVehicleControlReady = () => false, identityReady = false, acceptanceOnly = false }) {
  const processingEnabled = provider.enabled === true && env.WECHAT_PAY_LIVE_APPROVED === 'true' && env.WECHAT_PAY_RULES_VERSION === RULES_VERSION;
  const enabled = !acceptanceOnly && processingEnabled && identityReady && env.WECHAT_PAY_ACCEPT_NEW_ORDERS === 'true';
  const allowedKind = record => !acceptanceOnly || record?.kind === ACCEPTANCE_KIND;
  const sweepScope = acceptanceOnly ? { kind: ACCEPTANCE_KIND } : {};
  const lockId = openid => hash(`${env.TCB_ENV}:${openid}`);
  const ready = () => { if (!processingEnabled) throw error('PAYMENT_DISABLED', '真实支付尚未完成配置与验收'); };
  const owned = async (paymentId, openid) => {
    const p = await read(db, 'payment_orders', paymentId);
    if (!p || !allowedKind(p) || p.openid !== openid) throw error('PAYMENT_NOT_FOUND', '支付单不存在');
    return p;
  };
  async function clearUser(tx, p) {
    const key = lockId(p.openid), lock = await read(tx, 'payment_customer_locks', key);
    if (lock?.paymentId === p._id) await tx.collection('payment_customer_locks').doc(key).set({ paymentId: null, updatedAt: new Date(now()) });
  }
  async function queueRefund(tx, p, amountFen, reason) {
    if (!Number.isSafeInteger(amountFen) || amountFen <= 0 || amountFen > p.amountFen || p.status !== 'success') throw error('REFUND_AMOUNT_INVALID');
    const refundId = `R${p._id.slice(1)}`;
    const existing = await read(tx, 'payment_refunds', refundId);
    if (existing) {
      if (existing.amountFen !== amountFen) throw error('REFUND_CONFLICT');
      return refundId;
    }
    await tx.collection('payment_refunds').doc(refundId).set({ paymentId: p._id, tripId: p.tripId || '', scenicAreaId: p.scenicAreaId,
      kind: p.kind || 'deposit', campaignId: p.campaignId || '', outTradeNo: p.outTradeNo, outRefundNo: refundId, transactionId: p.transactionId, amountFen, totalFen: p.amountFen,
      status: 'requested', reason, createdAt: new Date(now()), updatedAt: new Date(now()), nextAttemptAt: now() });
    await tx.collection('payment_orders').doc(p._id).update({ refundId, refundStatus: 'requested', updatedAt: new Date(now()) });
    return refundId;
  }
  async function create({ openid, ugvID, idempotencyKey }) {
    ready();
    if (!enabled) throw error('PAYMENT_NEW_ORDERS_PAUSED', '暂不接收新的付款，可继续查询原订单');
    const policy = billing.meterPolicy(env);
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(idempotencyKey || '') || !/^[A-Za-z0-9_-]{1,64}$/.test(ugvID || '')) throw error('PAYMENT_INVALID_INPUT');
    const paymentId = `P${hash(`${env.TCB_ENV}:${openid}:${idempotencyKey}`)}`;
    let p = await read(db, 'payment_orders', paymentId);
    if (p && (p.kind === ACCEPTANCE_KIND || p.openid !== openid || p.ugvID !== ugvID)) throw error('PAYMENT_IDEMPOTENCY_CONFLICT');
    if (!p) {
      const old = await db.collection('trips').where({ openid, status: db.command.in(['active', 'waiting_pickup', 'ongoing']) }).limit(1).get();
      if (old.data?.length) throw error('PAYMENT_ACTIVE_TRIP', '请先处理未结束行程');
      const vehicle = row(await db.collection('vehicles').where({ ugvID }).limit(1).get());
      if (!vehicle) throw error('PAYMENT_VEHICLE_UNAVAILABLE');
      await runTransaction(db, async tx => {
        const existing = await read(tx, 'payment_orders', paymentId);
        if (existing) { if (existing.kind === ACCEPTANCE_KIND || existing.openid !== openid || existing.ugvID !== ugvID) throw error('PAYMENT_IDEMPOTENCY_CONFLICT'); return; }
        const lock = await read(tx, 'payment_customer_locks', lockId(openid));
        if (lock?.paymentId) throw error('PAYMENT_PENDING_EXISTS', '请先恢复或取消上一笔支付');
        const v = await read(tx, 'vehicles', vehicle._id);
        if (!vehicleUsable(v, now()) || v.activeOrderId || v.activeReservationId || !isVehicleControlReady(ugvID)) throw error('PAYMENT_VEHICLE_UNAVAILABLE', '车辆当前无法提供服务，请稍后重试');
        billing.meterSample(v, policy, now());
        const data = { idempotencyKey, provider: 'wechat', kind: 'deposit', status: 'pending', fulfillmentStatus: 'reserved', openid, ugvID,
          vehicleId: vehicle._id, scenicAreaId: v.scenicAreaId || 'tianmashan', outTradeNo: paymentId,
          appId: provider.appId, mchId: provider.mchId, amountFen: DEPOSIT_FEN, currency: 'CNY', rulesVersion: RULES_VERSION, billingMeterPolicy: policy,
          createdAt: new Date(now()), updatedAt: new Date(now()), expiresAt: now() + TIMEOUT_MS, nextAttemptAt: now() + 30000 };
        await tx.collection('payment_orders').doc(paymentId).set(data);
        await tx.collection('payment_customer_locks').doc(lockId(openid)).set({ paymentId, updatedAt: new Date(now()) });
        await tx.collection('vehicles').doc(vehicle._id).update({ activeReservationId: paymentId, reservationExpiresAt: data.expiresAt });
      });
      p = await owned(paymentId, openid);
    }
    return prepare(p, openid);
  }
  function acceptanceReady(openid) {
    ready();
    if (!identityReady) throw error('PAYMENT_IDENTITY_REQUIRED');
    const policy = acceptancePolicy(env, now());
    if (!policy.users.includes(openid)) throw error('PAYMENT_ACCEPTANCE_FORBIDDEN', '当前账号未获支付验收授权');
    return policy;
  }
  async function createAcceptance({ openid, idempotencyKey }) {
    const policy = acceptanceReady(openid);
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(idempotencyKey || '')) throw error('PAYMENT_INVALID_INPUT');
    const id = `P${hash(`${env.TCB_ENV}:acceptance:${policy.id}:${openid}:${idempotencyKey}`)}`;
    await runTransaction(db, async tx => {
      const existing = await read(tx, 'payment_orders', id);
      if (existing) {
        if (existing.kind !== ACCEPTANCE_KIND || existing.openid !== openid || existing.campaignId !== policy.id) throw error('PAYMENT_IDEMPOTENCY_CONFLICT');
        if (existing.amountFen !== policy.amountFen) throw error('PAYMENT_ACCEPTANCE_POLICY_CHANGED');
        return;
      }
      const campaign = await read(tx, 'payment_acceptance_campaigns', policy.id);
      if (campaign && campaign.fingerprint !== policy.fingerprint) throw error('PAYMENT_ACCEPTANCE_POLICY_CHANGED');
      const campaignAmountFen = campaign?.amountFen ?? DEPOSIT_FEN;
      const totalAmountFen = campaign?.totalAmountFen ?? Number(campaign?.orderCount || 0) * campaignAmountFen;
      if (campaign && (campaignAmountFen !== policy.amountFen ||
          (campaign.maximumTotalFen ?? 40000) !== policy.maximumTotalFen)) throw error('PAYMENT_ACCEPTANCE_POLICY_CHANGED');
      if (!Number.isSafeInteger(totalAmountFen) || totalAmountFen < 0 || campaign?.orderCount >= policy.maximumOrders ||
          totalAmountFen + policy.amountFen > policy.maximumTotalFen) throw error('PAYMENT_ACCEPTANCE_LIMIT', `本次授权最多两笔，共${policy.maximumTotalFen / 100}元`);
      if (campaign?.lastPaymentId) {
        const prior = await read(tx, 'payment_orders', campaign.lastPaymentId);
        if (prior?.refundStatus !== 'success' || campaign.receiptPaymentId !== prior._id) throw error('PAYMENT_ACCEPTANCE_RECEIPT_REQUIRED', '上一笔须退款成功且由付款人核对到账');
      }
      const lock = await read(tx, 'payment_customer_locks', lockId(openid));
      if (lock?.paymentId) throw error('PAYMENT_PENDING_EXISTS', '请先处理上一笔付款');
      const data = { idempotencyKey, provider: 'wechat', kind: ACCEPTANCE_KIND, status: 'pending', fulfillmentStatus: 'acceptance_only',
        campaignId: policy.id, authorizationRef: policy.authorizationRef, openid, scenicAreaId: 'payment_acceptance', outTradeNo: id,
        appId: provider.appId, mchId: provider.mchId, amountFen: policy.amountFen, currency: 'CNY', rulesVersion: RULES_VERSION,
        createdAt: new Date(now()), updatedAt: new Date(now()), expiresAt: Math.min(now() + TIMEOUT_MS, policy.expiresAt), nextAttemptAt: now() + 30000 };
      await tx.collection('payment_orders').doc(id).set(data);
      await tx.collection('payment_customer_locks').doc(lockId(openid)).set({ paymentId: id, updatedAt: new Date(now()) });
      await tx.collection('payment_acceptance_campaigns').doc(policy.id).set({
        fingerprint: policy.fingerprint, authorizationRef: policy.authorizationRef, expiresAt: policy.expiresAt,
        amountFen: policy.amountFen, maximumOrders: policy.maximumOrders, maximumTotalFen: policy.maximumTotalFen,
        totalAmountFen: totalAmountFen + policy.amountFen,
        orderCount: Number(campaign?.orderCount || 0) + 1, lastPaymentId: id,
        receiptPaymentId: campaign?.receiptPaymentId || '', receiptEvidenceRef: campaign?.receiptEvidenceRef || '', updatedAt: new Date(now()) });
    });
    return prepare(await owned(id, openid), openid);
  }
  // Uses current allowlist for recovery, without requiring new orders to remain enabled.
  function acceptanceReader(openid) {
    ready();
    if (env.TCB_ENV !== 'omo-platform-staging-d5a30d0fd8f' || !String(env.PAYMENT_ACCEPTANCE_OPENIDS || '').split(',').map(s => s.trim()).includes(openid)) throw error('PAYMENT_ACCEPTANCE_FORBIDDEN');
  }
  async function acceptanceOwned(id, openid) {
    acceptanceReader(openid);
    const p = await owned(id, openid);
    if (p.kind !== ACCEPTANCE_KIND) throw error('PAYMENT_NOT_FOUND');
    return p;
  }
  async function acceptanceActive(openid) {
    acceptanceReader(openid);
    const records = await db.collection('payment_orders').where({ openid, kind: ACCEPTANCE_KIND }).orderBy('createdAt', 'desc').limit(1).get();
    return records.data?.[0] ? view(records.data[0]) : null;
  }
  // Backend operator only; intentionally has NO HTTP or mini-program endpoint.
  // Evidence is the payer's confirmation, not a claim that WeChat status proves receipt.
  async function acknowledgeAcceptanceReceipt({ paymentId, evidenceRef, operatorRef }) {
    if (env.TCB_ENV !== 'omo-platform-staging-d5a30d0fd8f' || !reference(evidenceRef) || !reference(operatorRef)) throw error('PAYMENT_INVALID_INPUT');
    await runTransaction(db, async tx => {
      const p = await read(tx, 'payment_orders', paymentId);
      const r = p?.refundId && await read(tx, 'payment_refunds', p.refundId);
      if (p?.kind !== ACCEPTANCE_KIND || p.status !== 'success' || p.refundStatus !== 'success' || r?.status !== 'success' || r.amountFen !== p.amountFen) throw error('PAYMENT_ACCEPTANCE_RECEIPT_REQUIRED');
      if (p.receiptConfirmedAt) {
        if (p.receiptEvidenceRef !== evidenceRef || p.receiptOperatorRef !== operatorRef) throw error('PAYMENT_ACCEPTANCE_RECEIPT_CONFLICT');
        return;
      }
      const c = await read(tx, 'payment_acceptance_campaigns', p.campaignId);
      if (c?.lastPaymentId !== paymentId) throw error('PAYMENT_ACCEPTANCE_POLICY_CHANGED');
      await tx.collection('payment_acceptance_campaigns').doc(p.campaignId).update({ receiptPaymentId: paymentId, receiptEvidenceRef: evidenceRef,
        receiptOperatorRef: operatorRef, receiptConfirmedAt: new Date(now()) });
      await tx.collection('payment_orders').doc(paymentId).update({ receiptEvidenceRef: evidenceRef, receiptOperatorRef: operatorRef, receiptConfirmedAt: new Date(now()) });
    });
  }
  async function prepare(p, openid) {
    if (p.status === 'pending' && !p.prepayId && !p.cancelRequestedAt && now() < p.expiresAt) {
      const response = await provider.createJsapi({ outTradeNo: p.outTradeNo, amountFen: p.amountFen, openid,
        description: p.kind === ACCEPTANCE_KIND ? `oMo支付验收（${p.amountFen / 100}元，自动全额退款）` : 'oMo用车押金（单次费用最高200元）', expiresAt: p.expiresAt });
      if (!response.prepay_id) throw error('PAYMENT_PREPAY_INVALID');
      await runTransaction(db, async tx => {
        const latest = await read(tx, 'payment_orders', p._id);
        if (latest.status === 'pending' && !latest.cancelRequestedAt) await tx.collection('payment_orders').doc(p._id).update({ prepayId: response.prepay_id });
      });
    }
    return view(await owned(p._id, openid));
  }
  async function view(p) {
    const trip = p.kind !== ACCEPTANCE_KIND && p.tripId ? await read(db, 'trips', p.tripId) : null;
    return { paymentId: p._id, kind: p.kind || 'deposit', receiptConfirmedAt: p.receiptConfirmedAt || null, status: p.status, ugvID: p.ugvID, amountFen: p.amountFen, expiresAt: p.expiresAt,
      fulfillmentStatus: p.fulfillmentStatus, refundStatus: p.refundStatus || null, refundId: p.refundId || null,
      tripId: p.tripId || '', trip: trip ? { tripId: trip._id, runtimeId: trip.runtimeId, ugvID: trip.ugvID, status: trip.status, startTime: trip.startTime, waitStartTime: trip.waitStartTime, orderNo: trip.orderNo, paymentId: p._id, paymentProvider: 'wechat' } : null,
      clientPayment: p.status === 'pending' && p.prepayId && !p.cancelRequestedAt && now() < p.expiresAt ? provider.buildClientPayment(p.prepayId) : null };
  }
  function assertTransaction(p, resource) {
    if (resource.appid !== p.appId || resource.mchid !== p.mchId || resource.out_trade_no !== p.outTradeNo || resource.payer?.openid !== p.openid ||
        resource.amount?.total !== p.amountFen || resource.amount?.currency !== 'CNY' || !Number.isSafeInteger(resource.amount?.payer_total) || resource.amount.payer_total < 0 || resource.amount.payer_total > p.amountFen || resource.trade_type !== 'JSAPI' || resource.trade_state !== 'SUCCESS' || !resource.transaction_id) throw error('PAYMENT_TRANSACTION_MISMATCH');
  }
  async function applyPayment(resource) {
    ready();
    const id = resource.out_trade_no;
    await runTransaction(db, async tx => {
      const p = await read(tx, 'payment_orders', id);
      if (!p || !allowedKind(p)) throw error('PAYMENT_NOT_FOUND');
      assertTransaction(p, resource);
      if (p.status === 'success') {
        if (p.transactionId !== resource.transaction_id) throw error('PAYMENT_TRANSACTION_MISMATCH');
        return;
      }
      const transactionKey = hash(`${p.mchId}:${resource.transaction_id}`);
      const mapped = await read(tx, 'payment_transactions', transactionKey);
      if (mapped && mapped.paymentId !== id) throw error('PAYMENT_TRANSACTION_MISMATCH');
      await tx.collection('payment_transactions').doc(transactionKey).set({ paymentId: id, transactionId: resource.transaction_id, mchId: p.mchId });
      if (p.kind === ACCEPTANCE_KIND) {
        const paid = { ...p, status: 'success', transactionId: resource.transaction_id };
        await tx.collection('payment_orders').doc(id).update({ status: 'success', transactionId: resource.transaction_id,
          payerAmountFen: resource.amount.payer_total, paidAt: resource.success_time || new Date(now()).toISOString(),
          fulfillmentStatus: 'refund_pending', updatedAt: new Date(now()), nextAttemptAt: Number.MAX_SAFE_INTEGER });
        await queueRefund(tx, paid, p.amountFen, '支付验收，全额退款，不提供用车服务');
        return;
      }
      const v = await read(tx, 'vehicles', p.vehicleId);
      const canFulfill = p.status === 'pending' && !p.cancelRequestedAt && now() < p.expiresAt &&
        v?.activeReservationId === id && !v.activeOrderId && vehicleUsable(v, now()) && isVehicleControlReady(p.ugvID);
      const paid = { ...p, status: 'success', transactionId: resource.transaction_id, paidAt: resource.success_time || new Date(now()).toISOString() };
      const patch = { status: 'success', transactionId: paid.transactionId, payerAmountFen: resource.amount.payer_total, paidAt: paid.paidAt, updatedAt: new Date(now()),
        fulfillmentStatus: canFulfill ? 'ready' : 'refund_pending', nextAttemptAt: canFulfill ? now() + 60000 : Number.MAX_SAFE_INTEGER };
      if (canFulfill) {
        const tripId = `T${id.slice(1)}`, runtimeId = `U${id.slice(1)}`;
        const trip = { orderNo: tripId, scenicAreaId: p.scenicAreaId, openid: p.openid, vehicleId: p.vehicleId, vehicleNo: p.ugvID, ugvID: p.ugvID,
          vehicleModel: v.model || 'oMo_Standard', simulation: false, paymentProvider: 'wechat', paymentId: id, transactionId: paid.transactionId,
          paymentStatus: 'paid', payStatus: 'paid', depositAmountFen: p.amountFen, payerAmountFen: resource.amount.payer_total, rulesVersion: RULES_VERSION,
          status: 'waiting_pickup', waitStartTime: new Date(now()), startTime: null, cost: 0, distance: 0, runtimeId,
          createTime: new Date(now()), createdAt: new Date(now()), updateTime: new Date(now()) };
        await tx.collection('trips').doc(tripId).set(trip);
        await tx.collection('trip_runtime').doc(runtimeId).set({ tripId, scenicAreaId: p.scenicAreaId, openid: p.openid, vehicleId: p.vehicleId, ugvID: p.ugvID,
          paymentProvider: 'wechat', trustedDistanceMeters: 0, distanceMetersRaw: 0, isTempParking: false, parkingSessions: [], createTime: new Date(now()) });
        await tx.collection('vehicles').doc(p.vehicleId).update({ activeOrderId: tripId, activeReservationId: null, status: 'active' });
        Object.assign(patch, { tripId, pickupExpiresAt: now() + TIMEOUT_MS });
      } else if (v?.activeReservationId === id) {
        // No trip and no command could have been authorized for this reservation.
        await tx.collection('vehicles').doc(p.vehicleId).update({ activeReservationId: null, reservationExpiresAt: null });
      }
      await tx.collection('payment_orders').doc(id).update(patch);
      if (!canFulfill) await queueRefund(tx, paid, p.amountFen, '支付后无法提供用车服务，全额退回');
    });
  }
  async function sync(paymentId, openid) {
    ready(); const p = await owned(paymentId, openid);
    if (p.status === 'pending') {
      const result = await provider.queryPayment(p.outTradeNo);
      if (result.trade_state === 'SUCCESS') await applyPayment(result);
      else if (result.trade_state === 'CLOSED' || result.trade_state === 'REVOKED') await markClosed(p);
    }
    const latest = await owned(paymentId, openid);
    if (latest.refundId) await processRefund(latest.refundId);
    return view(await owned(paymentId, openid));
  }
  async function markClosed(p) {
    await runTransaction(db, async tx => {
      const current = await read(tx, 'payment_orders', p._id);
      if (current.status !== 'pending') return;
      await tx.collection('payment_orders').doc(p._id).update({ status: 'closed', fulfillmentStatus: 'closed', closedAt: new Date(now()) });
      const v = p.kind === ACCEPTANCE_KIND ? null : await read(tx, 'vehicles', p.vehicleId);
      if (v?.activeReservationId === p._id) await tx.collection('vehicles').doc(p.vehicleId).update({ activeReservationId: null, reservationExpiresAt: null });
      await clearUser(tx, p);
    });
  }
  async function close(paymentId, openid) {
    ready(); let p = await owned(paymentId, openid);
    await runTransaction(db, async tx => {
      const latest = await read(tx, 'payment_orders', paymentId);
      if (latest.status === 'pending') await tx.collection('payment_orders').doc(paymentId).update({ cancelRequestedAt: new Date(now()) });
    });
    p = await owned(paymentId, openid);
    if (p.status === 'success') { if (p.kind !== ACCEPTANCE_KIND && p.tripId) await cancelTrip(p.tripId, openid); return view(await owned(paymentId, openid)); }
    if (p.status === 'closed') return view(p);
    try {
      const result = await provider.queryPayment(p.outTradeNo);
      if (result.trade_state === 'SUCCESS') await applyPayment(result);
      else {
        if (!['CLOSED', 'REVOKED'].includes(result.trade_state)) await provider.closePayment(p.outTradeNo);
        await markClosed(p);
      }
    } catch (err) {
      if (err.code === 'ORDERPAID') return sync(paymentId, openid);
      // Do not release while an in-flight create request could still reach WeChat.
      if (err.code === 'ORDER_NOT_EXIST' && now() > p.expiresAt + 60000) await markClosed(p);
      else throw err;
    }
    return view(await owned(paymentId, openid));
  }
  async function applyRefund(resource) {
    ready();
    const id = resource.out_refund_no;
    await runTransaction(db, async tx => {
      const r = await read(tx, 'payment_refunds', id);
      const p = r && await read(tx, 'payment_orders', r.paymentId);
      if (!r || !p || !allowedKind(r) || !allowedKind(p) || resource.out_trade_no !== p.outTradeNo || resource.transaction_id !== p.transactionId ||
          (resource.mchid && resource.mchid !== p.mchId) || resource.amount?.refund !== r.amountFen || resource.amount?.total !== p.amountFen ||
          (resource.amount.currency && resource.amount.currency !== 'CNY') || !resource.refund_id) throw error('REFUND_TRANSACTION_MISMATCH');
      const status = ({ SUCCESS: 'success', PROCESSING: 'processing', ABNORMAL: 'failed', CLOSED: 'closed' })[resource.refund_status || resource.status];
      if (!status) throw error('REFUND_STATUS_INVALID');
      if (r.status === 'success' || (['failed', 'closed'].includes(r.status) && status === 'processing')) return;
      await tx.collection('payment_refunds').doc(id).update({ status, refundId: resource.refund_id, successAt: resource.success_time || null, updatedAt: new Date(now()), nextAttemptAt: Math.max(Number(r.nextAttemptAt || 0), now() + 60000) });
      await tx.collection('payment_orders').doc(p._id).update({ refundStatus: status, ...(p.fulfillmentStatus === 'refund_pending' && status === 'success' ? { fulfillmentStatus: 'refunded' } : {}) });
      if (p.kind !== ACCEPTANCE_KIND && p.tripId) {
        const trip = await read(tx, 'trips', p.tripId);
        if (trip?.settleId) await tx.collection('trip_settlements').doc(trip.settleId).update({ refundStatus: status, refundId: id,
          settlementStatus: status === 'success' ? 'refunded' : ['failed', 'closed'].includes(status) ? 'refund_failed' : 'refund_pending',
          refundTime: status === 'success' ? resource.success_time || null : null });
      }
      if (status === 'success') await clearUser(tx, p);
    });
  }
  async function processRefund(id) {
    ready();
    const r = await runTransaction(db, async tx => {
      const current = await read(tx, 'payment_refunds', id);
      if (!current || ['success', 'closed'].includes(current.status) || current.nextAttemptAt > now()) return null;
      if (acceptanceOnly && (!allowedKind(current) || !allowedKind(await read(tx, 'payment_orders', current.paymentId)))) return null;
      const attempts = Number(current.attempts || 0) + 1;
      // Single durable lease per refund, across workers and front-end reconciliation.
      const delay = attempts <= 5 ? 60000 : Math.min(30, 5 * 2 ** (attempts - 6)) * 60000;
      await tx.collection('payment_refunds').doc(id).update({ attempts, lastAttemptAt: new Date(now()), nextAttemptAt: now() + delay });
      return current;
    });
    if (!r) return;
    try {
      const response = r.status === 'requested'
        ? await provider.requestRefund({ outRefundNo: r.outRefundNo, outTradeNo: r.outTradeNo, amountFen: r.amountFen, totalFen: r.totalFen, reason: r.reason })
        : await provider.queryRefund(r.outRefundNo);
      await applyRefund(response);
    } catch (err) {
      // Unknown outcomes keep the same durable refund number and the lease/backoff.
      await db.collection('payment_refunds').doc(id).update({ lastErrorCode: String(err.code || 'NETWORK_OR_VERIFY_ERROR'), updatedAt: new Date(now()) });
      throw err;
    }
  }
  async function assertPaidTrip(trip, tx = db) {
    ready();
    const p = trip?.paymentId && await read(tx, 'payment_orders', trip.paymentId);
    if (!p || p.kind === ACCEPTANCE_KIND || p.status !== 'success' || p.fulfillmentStatus !== 'ready' || p.refundId || p.tripId !== trip._id || p.openid !== trip.openid || p.ugvID !== trip.ugvID || p.amountFen !== DEPOSIT_FEN) throw error('PAYMENT_REQUIRED', '服务端尚未确认有效付款');
    return p;
  }
  async function claimInitialCommand(tripId, openid) {
    ready();
    return runTransaction(db, async tx => {
      const trip = await read(tx, 'trips', tripId);
      if (!trip || trip.openid !== openid || trip.status !== 'waiting_pickup') throw error('PAYMENT_TRIP_NOT_ACTIVE');
      const p = await assertPaidTrip(trip, tx);
      const v = await read(tx, 'vehicles', trip.vehicleId);
      if (!vehicleUsable(v, now()) || v.activeOrderId !== tripId || now() > p.pickupExpiresAt) throw error('PAYMENT_VEHICLE_UNAVAILABLE');
      const id = hash(`${tripId}:initial-mode`);
      if (await read(tx, 'payment_command_claims', id)) return false;
      await tx.collection('payment_command_claims').doc(id).set({ tripId, paymentId: p._id, status: 'attempted', createdAt: new Date(now()) });
      return true;
    });
  }
  async function startTrip(tripId, openid) {
    ready();
    return runTransaction(db, async tx => {
      const trip = await read(tx, 'trips', tripId);
      if (!trip || trip.openid !== openid) throw error('PAYMENT_NOT_FOUND');
      const p = await assertPaidTrip(trip, tx);
      if (trip.status === 'active') return { tripId, startTime: new Date(trip.startTime).getTime() };
      if (trip.status !== 'waiting_pickup' || now() > p.pickupExpiresAt) throw error('PAYMENT_PICKUP_EXPIRED');
      const v = await read(tx, 'vehicles', trip.vehicleId);
      if (!vehicleUsable(v, now()) || v.activeOrderId !== tripId || !isVehicleControlReady(trip.ugvID)) throw error('PAYMENT_VEHICLE_UNAVAILABLE');
      const policy = p.billingMeterPolicy;
      if (!policy) billing.fail();
      const sample = billing.meterSample(v, policy, now());
      const entry = { runtimeId: trip.runtimeId, sequence: 0, previousHash: '', sample };
      const chainHash = billing.digest(entry);
      await tx.collection('trip_meter_samples').doc(`${trip.runtimeId}_0`).set({ ...entry, sha256: chainHash });
      await tx.collection('trip_runtime').doc(trip.runtimeId).update({ odometerStart: sample.reading, odometerLast: sample.reading,
        trustedDistanceMeters: 0, distanceMetersRaw: 0, lastTelemetryAt: sample.sampleAt, mileageInvalid: false,
        billingMeterPolicy: policy, billingStartSample: sample, billingLastSample: sample, billingSampleCount: 1, billingChainHash: chainHash });
      await tx.collection('payment_orders').doc(p._id).update({ nextAttemptAt: Number.MAX_SAFE_INTEGER });
      await tx.collection('trips').doc(tripId).update({ status: 'active', startTime: new Date(now()), startAt: new Date(now()), updateTime: new Date(now()) });
      return { tripId, startTime: now() };
    });
  }
  // Called inside the same transaction as the vehicle telemetry write. An anomaly
  // remains sticky even if a later reading exceeds the pre-reset reading.
  async function recordMeterSample(tx, vehicle, receivedAt) {
    if (!vehicle.activeOrderId) return;
    const trip = await read(tx, 'trips', vehicle.activeOrderId);
    if (!trip || trip.paymentProvider !== 'wechat' || trip.status !== 'active') return;
    const runtime = await read(tx, 'trip_runtime', trip.runtimeId);
    if (!runtime || runtime.mileageInvalid) return;
    try {
      if (!runtime.billingMeterPolicy || !runtime.billingLastSample) billing.fail();
      const sample = billing.meterSample(vehicle, runtime.billingMeterPolicy, receivedAt);
      if (sample.sampleAt === runtime.billingLastSample.sampleAt && sample.reading === runtime.billingLastSample.reading) return;
      billing.validateStep(runtime.billingLastSample, sample, runtime.billingMeterPolicy);
      const entry = { runtimeId: trip.runtimeId, sequence: runtime.billingSampleCount, previousHash: runtime.billingChainHash, sample };
      const chainHash = billing.digest(entry);
      await tx.collection('trip_meter_samples').doc(`${trip.runtimeId}_${entry.sequence}`).set({ ...entry, sha256: chainHash });
      await tx.collection('trip_runtime').doc(trip.runtimeId).update({ odometerLast: sample.reading,
        trustedDistanceMeters: sample.reading - runtime.billingStartSample.reading, distanceMetersRaw: sample.reading - runtime.billingStartSample.reading,
        lastTelemetryAt: sample.sampleAt, billingLastSample: sample, billingSampleCount: entry.sequence + 1, billingChainHash: chainHash });
    } catch (err) {
      if (err.code !== 'PAYMENT_MILEAGE_UNVERIFIED') throw err;
      await tx.collection('trip_runtime').doc(trip.runtimeId).update({ mileageInvalid: true,
        billingAnomaly: { code: err.code, receivedAt, sampleAt: vehicle.lastReportAt ?? null,
          reading: vehicle.statusInfo?.[runtime.billingMeterPolicy?.field] ?? null } });
    }
  }
  async function updateRuntime(runtimeId, openid, parkingAction) {
    ready();
    return runTransaction(db, async tx => {
      const r = await read(tx, 'trip_runtime', runtimeId), trip = r?.tripId && await read(tx, 'trips', r.tripId);
      if (!trip || trip.openid !== openid || trip.status !== 'active') throw error('PAYMENT_TRIP_NOT_ACTIVE');
      await assertPaidTrip(trip, tx);
      const sessions = Array.isArray(r.parkingSessions) ? r.parkingSessions.slice() : [];
      if (parkingAction === 'start' && !r.isTempParking) sessions.push({ startAt: new Date(now()), endAt: null });
      else if (parkingAction === 'end' && r.isTempParking && sessions.length && !sessions.at(-1).endAt) sessions[sessions.length - 1] = { ...sessions.at(-1), endAt: new Date(now()) };
      else if (parkingAction && !['start', 'end'].includes(parkingAction)) throw error('PAYMENT_INVALID_INPUT');
      await tx.collection('trip_runtime').doc(runtimeId).update({ parkingSessions: sessions,
        isTempParking: parkingAction === 'start' ? true : parkingAction === 'end' ? false : Boolean(r.isTempParking), lastUpdateAt: new Date(now()) });
      return { updated: true };
    });
  }
  async function cancelTrip(tripId, openid) {
    ready();
    return runTransaction(db, async tx => {
      const trip = await read(tx, 'trips', tripId);
      if (!trip || trip.openid !== openid) throw error('PAYMENT_NOT_FOUND');
      if (trip.status === 'cancelled') {
        const payment = trip.paymentId && await read(tx, 'payment_orders', trip.paymentId);
        if (payment?.tripId === tripId && payment.openid === openid && payment.refundId && payment.refundStatus) {
          return { tripId, refundId: payment.refundId, refundStatus: payment.refundStatus };
        }
        // Older cancelled records may not have linked payment details.
        return { tripId, refundStatus: 'requested' };
      }
      if (trip.status !== 'waiting_pickup') throw error('PAYMENT_TRIP_ALREADY_ACTIVE');
      const p = await assertPaidTrip(trip, tx);
      await tx.collection('trips').doc(tripId).update({ status: 'cancelled', cancelTime: new Date(now()), endAt: new Date(now()), updateTime: new Date(now()) });
      await tx.collection('payment_orders').doc(p._id).update({ fulfillmentStatus: 'refund_pending', nextAttemptAt: Number.MAX_SAFE_INTEGER });
      // Commands might already have reached the car: quarantine until an operator verifies safe idle.
      const v = await read(tx, 'vehicles', trip.vehicleId);
      if (v?.activeOrderId === tripId) await tx.collection('vehicles').doc(trip.vehicleId).update({ paymentHold: 'cancelled_trip_requires_safe_idle_check', status: 'maintenance' });
      const refundId = await queueRefund(tx, p, p.amountFen, '取消叫车或用车失败，全额退回');
      return { tripId, refundId, refundStatus: 'requested', vehicleReleaseStatus: 'requires_safe_idle_check' };
    });
  }
  async function endTrip(tripId, openid) {
    ready();
    return runTransaction(db, async tx => {
      const trip = await read(tx, 'trips', tripId);
      if (!trip || trip.openid !== openid) throw error('PAYMENT_NOT_FOUND');
      if (trip.status === 'completed') return { tripId, settleId: trip.settleId, totalFee: trip.cost };
      if (trip.status !== 'active') throw error('PAYMENT_TRIP_NOT_ACTIVE');
      const p = await assertPaidTrip(trip, tx), runtime = await read(tx, 'trip_runtime', trip.runtimeId);
      const v = await read(tx, 'vehicles', trip.vehicleId);
      if (!vehicleUsable(v, now()) || v.activeOrderId !== tripId) throw error('PAYMENT_VEHICLE_UNAVAILABLE');
      if (!runtime || runtime.mileageInvalid || !runtime.billingMeterPolicy || !runtime.billingLastSample) billing.fail();
      const endAt = now();
      const endSample = billing.meterSample(v, runtime.billingMeterPolicy, endAt);
      // Do not silently bridge a telemetry gap. The final sample must have been
      // persisted by the telemetry transaction, including the start-only case.
      if (endSample.sampleAt !== runtime.billingLastSample.sampleAt || endSample.reading !== runtime.billingLastSample.reading ||
          endAt - endSample.sampleAt > runtime.billingMeterPolicy.maxGapMs) billing.fail();
      const trusted = runtime;
      const amounts = settlementAmounts(trip, trusted, endAt), settleId = `S${tripId.slice(1)}`;
      const billingEvidence = billing.buildEvidence({ trip, runtime: trusted, endAt, endSample, amounts, pricingVersion: PRICING_VERSION, rulesVersion: RULES_VERSION });
      const settlement = { scenicAreaId: p.scenicAreaId, tripId, orderId: tripId, orderNo: trip.orderNo, openid, vehicleId: trip.vehicleId,
        paymentProvider: 'wechat', paymentId: p._id, transactionId: p.transactionId, billingEvidence, pricingVersion: `${PRICING_VERSION}+${RULES_VERSION}`,
        depositAmount: 200, depositAmountFen: p.amountFen, payerDepositAmountFen: p.payerAmountFen, total: amounts.totalFen / 100,
        fee: { total: amounts.totalFen / 100, timeFee: { amount: amounts.timeFen / 100 }, distanceFee: { amount: amounts.distanceFen / 100 }, parkingFee: { amount: amounts.parkingFen / 100 } },
        rawAmountFen: amounts.rawFen, capDiscountFen: amounts.capDiscountFen, originalAmountCents: amounts.totalFen, effectiveAmountCents: amounts.totalFen,
        refundAmount: amounts.refundFen / 100, refundAmountFen: amounts.refundFen, extraPayAmount: 0, extraPayAmountFen: 0,
        paymentStatus: 'paid', settlementStatus: amounts.refundFen ? 'refund_pending' : 'completed', refundStatus: amounts.refundFen ? 'requested' : 'none',
        refundTime: null, createTime: new Date(now()), settledAt: new Date(now()), updateTime: new Date(now()) };
      await tx.collection('trip_settlements').doc(settleId).set(settlement);
      await tx.collection('trips').doc(tripId).update({ status: 'completed', settleId, cost: amounts.totalFen / 100,
        originalAmountCents: amounts.totalFen, effectiveAmountCents: amounts.totalFen, distance: trusted.trustedDistanceMeters / 1000, distanceKm: trusted.trustedDistanceMeters / 1000,
        durationMinutes: amounts.minutes, endTime: new Date(now()), endAt: new Date(now()), updateTime: new Date(now()) });
      await tx.collection('trip_runtime').doc(trip.runtimeId).update({ trustedDistanceMeters: trusted.trustedDistanceMeters, distanceMetersRaw: trusted.trustedDistanceMeters });
      await tx.collection('payment_orders').doc(p._id).update({ fulfillmentStatus: 'completed', nextAttemptAt: Number.MAX_SAFE_INTEGER });
      await tx.collection('vehicles').doc(trip.vehicleId).update({ paymentHold: 'ended_trip_requires_safe_idle_check', status: 'maintenance' });
      if (amounts.refundFen) await queueRefund(tx, p, amounts.refundFen, '行程结束，退还押金差额');
      else await clearUser(tx, p);
      return { tripId, settleId, totalFee: amounts.totalFen / 100, refundStatus: settlement.refundStatus, vehicleReleaseStatus: 'requires_safe_idle_check' };
    });
  }
  async function active(openid) {
    ready(); const lock = await read(db, 'payment_customer_locks', lockId(openid));
    return lock?.paymentId ? view(await owned(lock.paymentId, openid)) : null;
  }
  let sweeping = false;
  async function sweep() {
    if (!processingEnabled || sweeping) return;
    sweeping = true;
    try {
      // Order by retry time, then move every attempted record back: errors cannot starve later records.
      const pending = await db.collection('payment_orders').where({ ...sweepScope, status: db.command.in(['pending', 'success']), nextAttemptAt: db.command.lte(now()) }).orderBy('nextAttemptAt', 'asc').limit(50).get();
      for (const p of pending.data || []) {
        await db.collection('payment_orders').doc(p._id).update({ nextAttemptAt: now() + 60000 });
        try {
          if (p.status === 'pending') { if (now() >= p.expiresAt || p.cancelRequestedAt) await close(p._id, p.openid); else await sync(p._id, p.openid); }
          else if (!acceptanceOnly && p.fulfillmentStatus === 'ready' && now() > p.pickupExpiresAt) {
            const trip = await read(db, 'trips', p.tripId);
            if (trip?.status === 'waiting_pickup') await cancelTrip(p.tripId, p.openid);
          }
        } catch (err) { console.warn('[PAYMENT] reconciliation deferred', { code: err.code || 'NETWORK_OR_VERIFY_ERROR' }); }
      }
      const refunds = await db.collection('payment_refunds').where({ ...sweepScope, status: db.command.in(['requested', 'processing', 'failed']), nextAttemptAt: db.command.lte(now()) }).orderBy('nextAttemptAt', 'asc').limit(50).get();
      for (const r of refunds.data || []) { try { await processRefund(r._id); } catch {} }
    } finally { sweeping = false; }
  }
  return { enabled, processingEnabled, config: () => ({ enabled, depositAmountFen: DEPOSIT_FEN, maximumFeeFen: DEPOSIT_FEN, timeoutSeconds: TIMEOUT_MS / 1000, supplementsEnabled: false }),
    async retry(paymentId, openid) { const p = await owned(paymentId, openid); return p.kind === ACCEPTANCE_KIND ? createAcceptance({ openid, idempotencyKey: p.idempotencyKey }) : create({ openid, ugvID: p.ugvID, idempotencyKey: p.idempotencyKey }); },
    acceptanceConfig(openid) {
      let limits;
      try { limits = acceptanceLimits(env); } catch { return { enabled: false, amountFen: null, maximumOrders: 2, maximumTotalFen: null }; }
      let enabled = false;
      try { acceptanceReady(openid); enabled = true; } catch {}
      return { enabled, ...limits };
    },
    createAcceptance, acceptanceOwned, acceptanceActive, acknowledgeAcceptanceReceipt,
    create, view, owned, active, sync, close, applyPayment, applyRefund, processRefund, assertPaidTrip, claimInitialCommand, startTrip, recordMeterSample, updateRuntime, cancelTrip, endTrip, sweep,
    supplement: () => { throw error('PAYMENT_SUPPLEMENT_DISABLED', '本期费用上限200元，不收取补款'); } };
}
module.exports = { createPaymentService, settlementAmounts, vehicleUsable, RULES_VERSION, read };
