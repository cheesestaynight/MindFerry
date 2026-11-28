'use strict';
// MindFerry: resolve {{VAR}} / ${VAR} placeholders in librechat.yaml against
// process.env after the stock LibreChat loader runs. The stock loader
// (loadYaml + createCustomConfigLoader in @librechat/api) parses the YAML
// verbatim and never substitutes env vars, so without this step the Raindrop
// MCP server config kept the literal '{{RAINDROP_MCP_CLIENT_ID}}' string and
// Raindrop rejected the OAuth authorize URL with 'client_id is not found'.
// Placeholders for unset variables are left untouched so a missing variable
// stays visible instead of silently becoming an empty string.
const path = require('path');
const { loadYaml, redactConfigSecretMaps, createCustomConfigLoader } = require('@librechat/api');

const projectRoot = path.resolve(__dirname, '..', '..', '..', '..');
const defaultConfigPath = path.resolve(projectRoot, 'librechat.yaml');

const PLACEHOLDER_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}|\$\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}/g;

function resolveEnvPlaceholders(value) {
  if (typeof value === 'string') {
    return value.replace(PLACEHOLDER_RE, (match, braced, dollar) => {
      const name = braced || dollar;
      return process.env[name] !== undefined ? process.env[name] : match;
    });
  }
  if (Array.isArray(value)) {
    return value.map(resolveEnvPlaceholders);
  }
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      value[key] = resolveEnvPlaceholders(value[key]);
    }
    return value;
  }
  return value;
}

const baseLoadCustomConfig = createCustomConfigLoader({
  loadLocal: loadYaml,
  defaultConfigPath,
  redactConfig: redactConfigSecretMaps,
});

module.exports = async (...args) => resolveEnvPlaceholders(await baseLoadCustomConfig(...args));
