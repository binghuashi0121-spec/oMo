import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { PageResult } from '../domain/models';
import { RepositoryService } from './repository.service';

export interface HistoricalOrder {
  id: string;
  orderNo: string;
  scenicAreaId: string;
  scenicAreaName?: string;
  vehicleNo?: string;
  status: string;
  startAt?: string;
  endAt: string;
  paymentStatus?: string;
  refundStatus?: string;
  paidAmountCents?: number;
  refundedAmountCents?: number;
  currency?: string;
}

interface HistoricalOrderFilters {
  keyword?: string;
  scenicAreaId?: string;
  fromEndAt?: string;
  toEndAt?: string;
  page: number;
  pageSize: number;
}

const collectionName = 'historical_orders';
const projection = {
  _id: true,
  orderNo: true,
  scenicAreaId: true,
  scenicAreaName: true,
  vehicleNo: true,
  status: true,
  startAt: true,
  endAt: true,
  paymentStatus: true,
  refundStatus: true,
  paidAmountCents: true,
  refundedAmountCents: true,
  currency: true,
};

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function amount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function isoDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value ? value : undefined;
}

function toOrder(doc: Record<string, unknown>): HistoricalOrder {
  const id = text(doc._id);
  const orderNo = text(doc.orderNo);
  const scenicAreaId = text(doc.scenicAreaId);
  const status = text(doc.status);
  const endAt = isoDate(doc.endAt);
  if (!id || !orderNo || !scenicAreaId || !status || !endAt) {
    throw new ServiceUnavailableException('历史订单索引记录不完整');
  }
  return {
    id,
    orderNo,
    scenicAreaId,
    status,
    endAt,
    scenicAreaName: text(doc.scenicAreaName),
    vehicleNo: text(doc.vehicleNo),
    startAt: isoDate(doc.startAt),
    paymentStatus: text(doc.paymentStatus),
    refundStatus: text(doc.refundStatus),
    paidAmountCents: amount(doc.paidAmountCents),
    refundedAmountCents: amount(doc.refundedAmountCents),
    currency: typeof doc.currency === 'string' && /^[A-Z]{3}$/.test(doc.currency) ? doc.currency : undefined,
  };
}

@Injectable()
export class HistoricalOrdersRepository {
  constructor(@Inject(RepositoryService) private readonly repository: RepositoryService) {}

  async list(filters: HistoricalOrderFilters): Promise<PageResult<HistoricalOrder>> {
    const { page, pageSize, fromEndAt, toEndAt } = filters;
    if (!this.repository.isCloudbase()) return { items: [], total: 0, page, pageSize };

    const db = this.repository.rawDatabase();
    const collection = db.collection(collectionName);
    const conditions: object[] = [];
    const scenicAreaId = filters.scenicAreaId?.trim();
    if (scenicAreaId && scenicAreaId !== 'all') conditions.push({ scenicAreaId });
    if (fromEndAt) conditions.push({ endAt: db.command.gte(fromEndAt) });
    if (toEndAt) conditions.push({ endAt: db.command.lte(toEndAt) });
    const keyword = filters.keyword?.trim();
    if (keyword) {
      const regexp = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match = db.RegExp({ regexp, options: 'i' });
      conditions.push(db.command.or([{ orderNo: match }, { vehicleNo: match }]));
    }

    const query = conditions.length ? collection.where(db.command.and(conditions)) : collection;
    const count = await query.count();
    if (!Number.isSafeInteger(count.total) || count.total < 0) {
      throw new ServiceUnavailableException('历史订单数量暂不可用');
    }
    const offset = (page - 1) * pageSize;
    if (offset >= count.total) return { items: [], total: count.total, page, pageSize };
    const result = await query.orderBy('endAt', 'desc').orderBy('_id', 'asc')
      .skip(offset).limit(pageSize).field(projection).get();
    if (!Array.isArray(result.data)) throw new ServiceUnavailableException('历史订单暂不可用');
    return { items: result.data.map(toOrder), total: count.total, page, pageSize };
  }

  async find(id: string): Promise<HistoricalOrder | null> {
    if (!this.repository.isCloudbase()) return null;
    const result = await this.repository.rawDatabase().collection(collectionName).where({ _id: id })
      .limit(1).field(projection).get();
    if (!Array.isArray(result.data)) throw new ServiceUnavailableException('历史订单暂不可用');
    return result.data.length ? toOrder(result.data[0]) : null;
  }
}
