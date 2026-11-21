import gulpError from './utils/gulpError';
const cloudbase = require('./services/cloudbase');
App({
    onLaunch() {
        cloudbase.initialize();
    },
    onShow() {
        if (gulpError !== 'gulpErrorPlaceHolder') {
            wx.redirectTo({
                url: `/pages/gulp-error/index?gulpError=${gulpError}`,
            });
        }
    },
});
