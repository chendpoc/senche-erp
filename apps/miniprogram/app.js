const cloudbase = require('./services/cloudbase');
App({
    onLaunch(options) {
        if (cloudbase.initialize().state === 'initialized') {
            const login = require('./services/warehouse-api').startSession();
            login.catch(() => {});
            if (options?.path === 'pages/samples/index') this.librarySession = login;
        }
    },
    onHide() { this.librarySession = null; },
});
