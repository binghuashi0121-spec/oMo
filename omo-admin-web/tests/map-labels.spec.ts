import { describe, expect, it } from 'vitest';
import { placeMapLabels } from '../src/utils/map-labels';

describe('map label placement', () => {
  it('reserves space for the selection before colliding neighbours, independent of input order', () => {
    const labels = placeMapLabels([
      { id: 'a', x: 250, y: 250, selected: false },
      { id: 'b', x: 250, y: 250, selected: false },
      { id: 'selected', x: 250, y: 250, selected: true },
    ], 800, 600);
    expect(labels.get('selected')?.visible).toBe(true);
    expect(labels.get('a')?.visible).toBe(true);
    expect(labels.get('a')!.left + labels.get('a')!.width).toBeLessThan(labels.get('selected')!.left);
    expect(labels.get('b')?.visible).toBe(false);
  });
  it('keeps a label inside the visible map at its right edge', () => {
    const label = placeMapLabels([{ id: 'car', x: 790, y: 300, selected: true }], 800, 600).get('car')!;
    expect(label.visible).toBe(true);
    expect(label.left + label.width).toBeLessThanOrEqual(792);
    expect(label.top + label.height).toBeLessThanOrEqual(538);
  });
  it('hides offscreen or invalid labels without treating missing geography as a visible position', () => {
    const labels = placeMapLabels([{ id: 'outside', x: -5, y: 40, selected: true }, { id: 'invalid', x: NaN, y: 40, selected: false }], 800, 600);
    expect(labels.get('outside')?.visible).toBe(false);
    expect(labels.get('invalid')?.visible).toBe(false);
  });
  it('keeps labels close to a shrinking marker while retaining readable label dimensions', () => {
    const label = placeMapLabels([{ id: 'car', x: 250, y: 250, selected: true, offset: 28 }], 800, 600).get('car')!;
    expect(label.left).toBe(278);
    expect(label.width).toBe(150);
  });
});
