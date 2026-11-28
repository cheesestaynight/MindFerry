// Unified Context API (L3 v1) route. This file only re-exports the router
// built by @librechat/api; all logic lives in packages/api/src/context.
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const YAML = require('yaml');
const { createContextApiRouter } = require('@librechat/api');
const { getAppConfig } = require('~/server/services/Config');
const db = require('~/models');

// Resolve the `context` section of the app config. getAppConfig() is tried
// first; the YAML file is read directly as a fallback because the
// AppService processing inside getAppConfig() drops keys it does not know:
// the `context` section is present in the parsed librechat.yaml but absent
// from the object getAppConfig() returns (verified 2026-11-23).
async function loadContextConfig() {
  try {
    const cfg = await getAppConfig({ baseOnly: true });
    if (cfg && cfg.context && typeof cfg.context === 'object') {
      return cfg.context;
    }
  } catch (e) {
    // Fall through to the YAML file.
  }
  const candidates = [
    process.env.CONFIG_PATH,
    path.join(__dirname, '..', '..', '..', 'librechat.yaml'),
    '/app/librechat.yaml',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const parsed = YAML.parse(fs.readFileSync(candidate, 'utf8'));
      if (parsed && parsed.context && typeof parsed.context === 'object') {
        return parsed.context;
      }
    } catch (e) {
      // Try the next candidate.
    }
  }
  return undefined;
}

module.exports = createContextApiRouter({
  methods: db,
  db: () => mongoose.connection.db,
  getConfig: loadContextConfig,
});
