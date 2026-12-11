// The normal homepage can reopen a reservation if the start response was interrupted.
const { VEHICLE, home } = require('../../utils/scanRide');
Page({
  onLoad(options) {
    if (options?.ugvID !== VEHICLE) return home();
    wx.redirectTo({ url: '/pages/querenyongche1/querenyongche1?ugvID=' + VEHICLE });
  }
});
