import type { CategoryTotals, DataCategory } from '@/types/domain';

export const categoryLabels: Record<DataCategory, string> = {
  business: '已核实业务', test: '测试', acceptance: '资金验收', unverified: '待核实',
};
export const categories = Object.keys(categoryLabels) as DataCategory[];
export const emptyCategoryTotals = (): CategoryTotals => ({ business: 0, test: 0, acceptance: 0, unverified: 0 });
