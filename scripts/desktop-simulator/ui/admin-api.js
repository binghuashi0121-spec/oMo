import { request } from './client.js';
let selected = '';
export function setScenicContext(id) { selected = id; }
async function read(path, query={}) {
  const values = new URLSearchParams();
  for (const [key,value] of Object.entries(query)) if (value != null && value !== '') values.set(key,String(value));
  const reply = await request('/api/admin/v1'+path+'?'+values);
  return reply.data;
}
export const api = Object.freeze({
  scenicAreas:()=>read('/scenic-areas'),
  orders:query=>read('/orders',query),
  order:id=>read('/orders/'+encodeURIComponent(id),{scenicAreaId:selected}),
  financeSummary:(scenicAreaId,dataCategory)=>read('/finance/summary',{scenicAreaId,dataCategory}),
  settlements:query=>read('/finance/settlements',query),
  settlement:id=>read('/finance/settlements/'+encodeURIComponent(id),{scenicAreaId:selected}),
  vehicles:()=>read('/map/vehicles',{scenicAreaId:selected})
});
