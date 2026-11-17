const { withNavigationLayout } = require('../../utils/navigationLayout');
Page(withNavigationLayout({
  data: {},

  onShareAppMessage() {
    return {};
  },
}));