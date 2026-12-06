// Social layer: messages, groups, weekly predictions and polls. Mounted by src/server.js.
const weekly = require('./weekly');
module.exports = (app) => {
  weekly(app); // registers the lazy weekly-resolution hook first, then its routes
  require('./messages')(app);
  // Settle any finished prediction weeks right after startup (the free host may have slept through Monday).
  setTimeout(() => weekly.resolveDue({ force: true }).catch((e) => console.error('[weekly] startup resolve failed', e.message)), 1500).unref();
};
