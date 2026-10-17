// Generates specs/derived/qbittorrent.json from the official wiki page "WebUI API (qBittorrent 5.0)"
// (qbittorrent/qBittorrent.wiki @ 31ea4278, stored as specs/sources/qbittorrent-WebUI-API-5.0.md).
// qBittorrent publishes no OpenAPI document; the preferences table in the wiki is the documented contract.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const md = readFileSync(resolve(here, '../specs/sources/qbittorrent-WebUI-API-5.0.md'), 'utf8').split('\n');

// the "Get application preferences" section: a markdown table | `key` | type | description |
const start = md.findIndex((l) => l.startsWith('### Get application preferences'));
const end = md.findIndex((l, i) => i > start && l.startsWith('### Set application preferences'));
const props = {};
for (const line of md.slice(start, end)) {
  const m = /^\|\s*`([a-z0-9_]+)`\s*\|\s*([a-z]+)\s*\|/.exec(line);
  if (!m) continue;
  const [, key, type] = m;
  const t = { bool: 'boolean', integer: 'integer', float: 'number', number: 'number', string: 'string', object: 'object', array: 'array' }[type];
  if (!t) throw new Error(`unknown type ${type} for ${key}`);
  props[key] = { type: t };
}
if (Object.keys(props).length < 100) throw new Error(`only ${Object.keys(props).length} preferences parsed`);

const form = (properties, required = []) => ({
  required: true,
  content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', properties, required, additionalProperties: false } } },
});
const ok = { 200: { description: 'OK' } };

const spec = {
  openapi: '3.0.3',
  info: {
    title: 'qBittorrent WebUI API v2 (derived)',
    version: '5.0',
    'x-derived-from': 'qbittorrent/qBittorrent.wiki@31ea42784930d353f0f644054fd37dce9c4e0ab0 WebUI-API-(qBittorrent-5.0).md — preferences table parsed by scripts/derive-qbittorrent-spec.mjs',
  },
  paths: {
    '/api/v2/auth/login': { post: { requestBody: form({ username: { type: 'string' }, password: { type: 'string' } }, ['username', 'password']), responses: ok } },
    '/api/v2/app/preferences': { get: { responses: { 200: { description: 'preferences', content: { 'application/json': { schema: { $ref: '#/components/schemas/Preferences' } } } } } } },
    '/api/v2/app/setPreferences': {
      post: { requestBody: form({ json: { type: 'string', 'x-json-content': { $ref: '#/components/schemas/Preferences' } } }, ['json']), responses: ok },
    },
    '/api/v2/torrents/categories': { get: { responses: { 200: { description: 'categories', content: { 'application/json': { schema: { type: 'object', additionalProperties: { $ref: '#/components/schemas/Category' } } } } } } } },
    '/api/v2/torrents/createCategory': { post: { requestBody: form({ category: { type: 'string', minLength: 1 }, savePath: { type: 'string' } }, ['category']), responses: ok } },
    '/api/v2/torrents/editCategory': { post: { requestBody: form({ category: { type: 'string', minLength: 1 }, savePath: { type: 'string' } }, ['category', 'savePath']), responses: ok } },
  },
  components: {
    schemas: {
      Preferences: { type: 'object', properties: props, additionalProperties: false },
      Category: { type: 'object', properties: { name: { type: 'string' }, savePath: { type: 'string' } }, required: ['name', 'savePath'] },
    },
  },
};
writeFileSync(resolve(here, '../specs/derived/qbittorrent.json'), JSON.stringify(spec, null, 2) + '\n');
console.log(`qbittorrent.json: ${Object.keys(props).length} documented preferences`);
