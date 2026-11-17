// Screen-space placement only. Geographic positions and status data stay untouched.
interface LabelPoint { id: string; x: number; y: number; selected: boolean; height?: number; width?: number; offset?: number }
interface Box { left: number; top: number; width: number; height: number }
export function placeMapLabels(points: LabelPoint[], width: number, height: number) {
  const occupied: Box[] = [];
  const placed = new Map<string, Box & { visible: boolean }>();
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), value));
  const sorted = [...points].sort((a, b) => Number(b.selected) - Number(a.selected) || a.id.localeCompare(b.id));
  for (const point of sorted) {
    const w = point.width || (point.selected ? 150 : 116);
    const h = point.height || 54;
    const top = clamp(point.y - 26, height >= 340 ? 122 : 8, height - h - 62);
    const offset = point.offset ?? 40;
    const candidates = [point.x + offset, point.x - w - offset].map(left => ({ left: clamp(left, 8, width - w - 8), top, width: w, height: h }));
    const visiblePoint = Number.isFinite(point.x) && Number.isFinite(point.y) && point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height;
    const available = candidates.find(box => !occupied.some(other => box.left < other.left + other.width + 6 && box.left + box.width + 6 > other.left && box.top < other.top + other.height + 6 && box.top + box.height + 6 > other.top));
    const visible = visiblePoint && (point.selected || Boolean(available));
    const box = available || candidates[0]!;
    placed.set(point.id, { ...box, visible });
    if (visible) occupied.push(box);
  }
  return placed;
}
