// Display-only geometry. No authentication, navigation, storage or network access.
const DEFAULT_TOP = 66;

function computeNavigationLayout(windowInfo = {}, capsule = {}) {
  const status = Number(windowInfo.statusBarHeight);
  const statusBarHeight = Number.isFinite(status) && status >= 0 && status < 100 ? status : 20;
  const { top, bottom, width, height } = capsule;
  const validCapsule = [top, bottom, width, height].every(Number.isFinite)
    && top >= statusBarHeight && bottom > top && bottom <= statusBarHeight + 100
    && width > 0 && height > 0;
  return { omoNavigationTop: Math.round((validCapsule ? bottom : statusBarHeight + 44) + 2) };
}

function readNavigationLayout(platform) {
  let info = {};
  let capsule = {};
  try {
    if (typeof platform.getWindowInfo === 'function') info = platform.getWindowInfo() || {};
    else if (typeof platform.getSystemInfoSync === 'function') info = platform.getSystemInfoSync() || {};
  } catch (_) { /* Retain the safe layout fallback. */ }
  try {
    if (typeof platform.getMenuButtonBoundingClientRect === 'function') {
      capsule = platform.getMenuButtonBoundingClientRect() || {};
    }
  } catch (_) { /* A missing capsule must never block the page. */ }
  return computeNavigationLayout(info, capsule);
}

function withNavigationLayout(definition, platform) {
  const refresh = function() {
    try {
      const api = platform || (typeof wx !== 'undefined' ? wx : {});
      const layout = readNavigationLayout(api);
      if (this.data.omoNavigationTop !== layout.omoNavigationTop) this.setData(layout);
    } catch (_) { /* Business lifecycle execution remains independent of layout. */ }
  };
  const result = { ...definition, data: { omoNavigationTop: DEFAULT_TOP, ...definition.data } };
  ['onLoad', 'onResize'].forEach(name => {
    const original = definition[name];
    result[name] = function(...args) {
      refresh.call(this);
      if (typeof original === 'function') return original.apply(this, args);
    };
  });
  return result;
}

module.exports = { computeNavigationLayout, readNavigationLayout, withNavigationLayout };
