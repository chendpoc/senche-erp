const cloudbase = require('./services/cloudbase');
App({
    onLaunch() {
        cloudbase.initialize();
    },
});
