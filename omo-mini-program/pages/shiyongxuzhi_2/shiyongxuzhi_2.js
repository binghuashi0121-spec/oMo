const { withNavigationLayout } = require('../../utils/navigationLayout');
Page(withNavigationLayout({
  data: {},

  onShareAppMessage() {
    return {};
  },
  onClick() {
    setTimeout(() => {
      wx.navigateBack({ delta: 1 });
    }, 200);
  },
}));