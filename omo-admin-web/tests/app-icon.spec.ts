import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import AppIcon from '../src/components/AppIcon.vue';
import { allIconNames, iconPaths } from '../src/icons/registry';

describe('AppIcon', () => {
  it('renders every registered icon as a currentColor inline SVG', () => {
    expect(allIconNames.length).toBeGreaterThanOrEqual(23);

    for (const name of allIconNames) {
      const wrapper = mount(AppIcon, { props: { name } });
      const svg = wrapper.get('svg');
      expect(svg.attributes('data-icon')).toBe(name);
      expect(svg.attributes('stroke')).toBe('currentColor');
      expect(svg.attributes('stroke-width')).toBe('2');
      expect(wrapper.findAll('path')).toHaveLength(iconPaths[name].length);
    }
  });

  it('falls back safely when an unknown runtime name is received', () => {
    const wrapper = mount(AppIcon, { props: { name: 'not-registered' as never } });
    expect(wrapper.find('svg').exists()).toBe(true);
    expect(wrapper.findAll('path')).toHaveLength(iconPaths.info.length);
  });

});
