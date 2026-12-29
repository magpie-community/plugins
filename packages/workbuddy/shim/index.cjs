'use strict';

const path = require('node:path');

const appPath = process.env.WORKBUDDY_APP_PATH || '/Applications/WorkBuddy.app';
const sdkPath = path.join(
  appPath,
  'Contents',
  'Resources',
  'app.asar.unpacked',
  'native',
  'turing-sdk',
);
const upstream = require(sdkPath);
const cfpump = require(path.join(__dirname, 'cfpump.node'));

module.exports = {
  isSupported() {
    return upstream.isSupported();
  },
  getLoadError() {
    return upstream.getLoadError();
  },
  configure(...args) {
    return upstream.configure(...args);
  },
  fetchDeviceToken(options) {
    // TuringShield on macOS dispatches NSURLSession/GCD completion onto the main CFRunLoop,
    // which plain Node's libuv kqueue loop does not pump. Pump CFRunLoop while awaiting.
    const timer = setInterval(() => {
      try { cfpump.pump(); } catch {}
    }, 15);
    if (typeof timer.unref === 'function') timer.unref();
    return Promise.resolve()
      .then(() => upstream.fetchDeviceToken(options))
      .finally(() => clearInterval(timer));
  },
};
