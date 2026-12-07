const cloudbase = require('./services/cloudbase');
App({
    onLaunch() {
        if (cloudbase.initialize().state === 'initialized') {
            require('./services/warehouse-api').startSession().catch(() => {});
        }
    },
});
