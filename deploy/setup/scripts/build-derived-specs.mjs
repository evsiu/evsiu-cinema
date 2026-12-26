// Writes specs/derived/{sportarr,nzbdav,altmount-compat,maintainerr,bazarr,cleanuparr,evsiu}.json: OpenAPI 3.0 documents
// hand-derived from each project's SOURCE at the pinned commit (they publish no OpenAPI file). Every schema cites
// the files it was read from. These are weaker than a published spec: they are only as right as this reading.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const out = (name, spec) => writeFileSync(resolve(here, `../specs/derived/${name}.json`), JSON.stringify(spec, null, 2) + '\n');
const json = (schema) => ({ required: true, content: { 'application/json': { schema } } });
const form = (schema) => ({ required: true, content: { 'application/x-www-form-urlencoded': { schema } } });
const ok = (schema) => ({ 200: { description: 'OK', ...(schema ? { content: { 'application/json': { schema } } } : {}) } });
const created = { 201: { description: 'Created' }, 200: { description: 'OK' } };
const idPath = (type = 'integer') => [{ name: 'id', in: 'path', required: true, schema: { type } }];
const str = { type: 'string' };
const int = { type: 'integer' };
const bool = { type: 'boolean' };
const nstr = { type: 'string', nullable: true };
const httpUrl = { type: 'string', pattern: '^https?://' };
const info = (title, version, src) => ({ title: `${title} (derived from source)`, version, 'x-derived-from': src });

// ---------------------------------------------------------------- Sportarr
out('sportarr', {
  openapi: '3.0.3',
  info: info('Sportarr API', '4.1.10', 'Sportarr/Sportarr@66bbf9799a9bac170663247a5397cac6bc5eb9e4 (v4.1.10): docs/APPLICATION_API.md; src/Endpoints/{SystemStatusEndpoints,RootFolderAndNotificationEndpoints,DownloadClientEndpoints}.cs; src/Sportarr.Data/Models/{Download,Settings}.cs. JSON is camelCase (Startup/ServiceCollectionExtensions.cs ConfigureHttpJsonOptions); enums are numbers (no JsonStringEnumConverter on DownloadClientType).'),
  paths: {
    '/api/system/status': { get: { responses: ok({ type: 'object', properties: { appName: str, version: str, isDocker: bool } }) } },
    '/api/rootfolder': {
      get: { responses: ok({ type: 'array', items: { $ref: '#/components/schemas/RootFolder' } }) },
      post: { requestBody: json({ $ref: '#/components/schemas/RootFolder' }), responses: created },
    },
    '/api/downloadclient': {
      get: { responses: ok({ type: 'array', items: { $ref: '#/components/schemas/DownloadClient' } }) },
      post: { requestBody: json({ $ref: '#/components/schemas/DownloadClient' }), responses: created },
    },
    '/api/downloadclient/{id}': {
      put: { parameters: idPath(), requestBody: json({ $ref: '#/components/schemas/DownloadClient' }), responses: ok() },
      // DownloadClientEndpoints.cs:129 MapDelete → Results.NoContent() (used when USENET_BACKEND changes)
      delete: { parameters: idPath(), responses: { 204: { description: 'No Content' } } },
    },
    '/api/notification': {
      get: { responses: ok({ type: 'array', items: { $ref: '#/components/schemas/Notification' } }) },
      post: { requestBody: json({ $ref: '#/components/schemas/Notification' }), responses: created },
    },
    '/api/notification/{id}': { put: { parameters: idPath(), requestBody: json({ $ref: '#/components/schemas/Notification' }), responses: ok() } },
  },
  components: {
    schemas: {
      RootFolder: { type: 'object', required: ['path'], properties: { id: int, path: str, defaultQualityProfileId: { type: 'integer', nullable: true }, defaultDownloadClientCategory: nstr, accessible: bool, freeSpace: int, totalSpace: int, created: str } },
      DownloadClient: {
        type: 'object',
        required: ['name', 'host'],
        properties: {
          id: int, name: str, type: { type: 'integer', minimum: 0, maximum: 14 }, host: str, port: { type: 'integer', minimum: 1, maximum: 65535 },
          username: nstr, password: nstr, apiKey: nstr, urlBase: nstr, category: str, postImportCategory: nstr, directory: nstr,
          useSsl: bool, disableSslCertificateValidation: bool, enabled: bool, priority: int, sequentialDownload: bool, firstAndLastFirst: bool,
          initialState: int, recentPriority: int, olderPriority: int, removeCompletedDownloads: bool, removeFailedDownloads: bool,
          blackholeFolder: nstr, watchFolder: nstr, saveMagnetFiles: bool, readOnly: bool, postImportMode: int, tags: { type: 'array', items: int }, created: str, lastModified: nstr,
        },
      },
      Notification: {
        type: 'object',
        required: ['name', 'implementation'],
        properties: { id: int, name: str, implementation: str, enabled: bool, configJson: { type: 'string', 'x-json-content': { type: 'object' } }, tags: { type: 'array', items: int }, created: str, lastModified: str, lastNotificationSucceeded: { type: 'boolean', nullable: true }, lastNotificationError: nstr, lastNotificationAt: nstr },
      },
    },
  },
});

// ---------------------------------------------------------------- AltMount: the routes outside its published /api spec
// (specs/published/altmount-openapi.yaml covers /api/*). Read from javi11/altmount@v0.3.2 (14ad0f52):
// cmd/altmount/cmd/setup.go:304 app.Get("/live", handleFiberHealth); internal/api/server.go:167 app.Use("/sabnzbd",
// handleSABnzbd) — the *arrs call <urlBase>/api, so /sabnzbd/api; internal/api/sabnzbd_handlers.go:64-140 (apikey or
// ma_username+ma_password; modes addfile addurl queue pause resume switch history status get_config version; version
// answers {"status":true,"version":"4.5.0"}); internal/api/parsers.go:89 (api.key_override counts only at exactly 32 chars).
out('altmount-compat', {
  openapi: '3.0.3',
  info: info('AltMount health + SABnzbd-compatible API', '0.3.2', 'javi11/altmount@14ad0f52656469a26aedb25412ab495fa91bfdec (v0.3.2): cmd/altmount/cmd/setup.go (GET /live), internal/api/server.go (app.Use("/sabnzbd")), internal/api/sabnzbd_handlers.go (handleSABnzbd, handleSABnzbdVersion, handleSABnzbdGetConfig), internal/api/parsers.go (validateAPIKey).'),
  paths: {
    '/live': { get: { responses: { 200: { description: 'OK' } } } },
    '/sabnzbd/api': {
      get: {
        parameters: [
          { name: 'mode', in: 'query', required: true, schema: { type: 'string', enum: ['addfile', 'addurl', 'queue', 'pause', 'resume', 'switch', 'history', 'status', 'get_config', 'version'] } },
          { name: 'apikey', in: 'query', required: false, schema: { type: 'string', minLength: 32, maxLength: 32 } },
          { name: 'output', in: 'query', required: false, schema: { type: 'string', enum: ['json'] } },
        ],
        responses: ok({ type: 'object', properties: { status: bool, version: str, error: str } }),
      },
    },
  },
});

// ---------------------------------------------------------------- NzbDav
const NZBDAV_KEYS = [
  'api.categories', 'api.completed-downloads-dir', 'api.download-file-blocklist', 'api.duplicate-nzb-behavior', 'api.ensure-article-existence-categories',
  'api.ensure-importable-video', 'api.ignore-history-limit', 'api.import-strategy', 'api.key', 'api.manual-category', 'api.nzb-backup-enabled',
  'api.nzb-backup-location', 'api.strm-key', 'api.user-agent', 'arr.instances', 'db.is-startup-vacuum-enabled', 'general.base-url',
  'maintenance.remove-orphaned-schedule-enabled', 'maintenance.remove-orphaned-schedule-time', 'media.library-dir', 'rclone.host', 'rclone.mount-dir',
  'rclone.pass', 'rclone.rc-enabled', 'rclone.user', 'repair.enable', 'usenet.article-buffer-size', 'usenet.max-download-connections', 'usenet.providers',
  'usenet.streaming-priority', 'webdav.enforce-readonly', 'webdav.pass', 'webdav.preview-par2-files', 'webdav.show-hidden-files', 'webdav.user',
];
const conn = { type: 'object', required: ['Host', 'ApiKey'], properties: { Host: httpUrl, ApiKey: { type: 'string', minLength: 1 } }, additionalProperties: false };
out('nzbdav', {
  openapi: '3.0.3',
  info: info('NzbDav backend API', '0.6.4', 'nzbdav-dev/nzbdav@0c7d8e215e0602fa4bfb3fa358ee46cecc6ba76d (v0.6.4): backend/Api/Controllers/{IsOnboarding,CreateAccount,GetConfig,UpdateConfig}/*.cs, BaseApiController.cs (x-api-key = FRONTEND_BACKEND_API_KEY), backend/Config/{ConfigManager,UsenetProviderConfig,ArrConfig}.cs (System.Text.Json defaults: PascalCase, case-sensitive), frontend/server/app.ts (port 3000 proxies /api to the backend).'),
  paths: {
    '/api/is-onboarding': { post: { responses: ok({ type: 'object', required: ['isOnboarding'], properties: { status: bool, isOnboarding: bool } }) } },
    '/api/create-account': { post: { requestBody: form({ type: 'object', required: ['username', 'password', 'type'], additionalProperties: false, properties: { username: { type: 'string', minLength: 1 }, password: { type: 'string', minLength: 1 }, type: { type: 'string', enum: ['admin', 'Admin', 'webdav', 'WebDav'] } } }), responses: ok() } },
    '/api/get-config': {
      post: {
        requestBody: form({ type: 'object', required: ['config-keys'], additionalProperties: false, properties: { 'config-keys': { type: 'array', items: { type: 'string', enum: NZBDAV_KEYS } } } }),
        responses: ok({ type: 'object', properties: { status: bool, configItems: { type: 'array', items: { type: 'object', required: ['configName', 'configValue'], properties: { configName: str, configValue: str } } } } }),
      },
    },
    '/api/update-config': {
      post: {
        requestBody: form({
          type: 'object',
          minProperties: 1,
          propertyNames: { enum: NZBDAV_KEYS },
          additionalProperties: { type: 'string' },
          properties: {
            'usenet.providers': { type: 'string', 'x-json-content': { $ref: '#/components/schemas/UsenetProviderConfig' } },
            'arr.instances': { type: 'string', 'x-json-content': { $ref: '#/components/schemas/ArrConfig' } },
            'api.import-strategy': { type: 'string', enum: ['symlinks', 'strm'] },
            'repair.enable': { type: 'string', enum: ['true', 'false'] },
            'webdav.enforce-readonly': { type: 'string', enum: ['true', 'false'] },
            'usenet.max-download-connections': { type: 'string', pattern: '^[0-9]+$' },
            'usenet.streaming-priority': { type: 'string', pattern: '^[0-9]+$' },
          },
        }),
        responses: ok(),
      },
    },
  },
  components: {
    schemas: {
      UsenetProviderConfig: {
        type: 'object', required: ['Providers'], additionalProperties: false,
        properties: { Providers: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, required: ['Type', 'Host', 'Port', 'UseSsl', 'User', 'Pass', 'MaxConnections'], properties: { Type: { type: 'integer', enum: [0, 1, 2, 3] }, Host: { type: 'string', minLength: 1 }, Port: { type: 'integer', minimum: 1, maximum: 65535 }, UseSsl: bool, User: str, Pass: str, MaxConnections: { type: 'integer', minimum: 1 } } } } },
      },
      ArrConfig: {
        type: 'object', additionalProperties: false,
        properties: {
          RadarrInstances: { type: 'array', items: conn },
          SonarrInstances: { type: 'array', items: conn },
          QueueRules: { type: 'array', items: { type: 'object', required: ['Message', 'Action'], additionalProperties: false, properties: { Message: { type: 'string', minLength: 1 }, Action: { type: 'integer', enum: [0, 1, 2, 3] } } } },
        },
      },
    },
  },
});

// ---------------------------------------------------------------- Maintainerr
const server = { type: 'object', required: ['serverName', 'url', 'apiKey'], properties: { serverName: { type: 'string', minLength: 1 }, url: httpUrl, apiKey: { type: 'string', minLength: 1 }, tagExclusions: bool, exclusionTag: str, untagOnUnexclude: bool } };
const kindParam = [{ name: 'kind', in: 'path', required: true, schema: { type: 'string', enum: ['radarr', 'sonarr', 'sportarr'] } }];
out('maintainerr', {
  openapi: '3.0.3',
  info: info('Maintainerr API', '3.30.1', 'Maintainerr/Maintainerr@ad3911b8745813e9125c5578fb4375ff641d7b84 (3.30.1): apps/server/src/modules/settings/settings.controller.ts, rules/rules.controller.ts, rules/dtos/{rule,ruleGroup}.dto.ts, rules/constants/rules.constants.ts; packages/contracts/src/settings/{settings.ts,serviceUrl.ts,servarr/*.ts,seerr/*.ts}, media-server/jellyfin/jellyfinSetting.ts, rules/constants.ts, collections/servarr-action.ts. Zod objects strip unknown keys (not an error).'),
  paths: {
    '/api/settings': {
      get: { responses: ok({ type: 'object' }) },
      patch: { requestBody: json({ $ref: '#/components/schemas/SettingsUpdate' }), responses: ok() },
    },
    '/api/settings/jellyfin': { post: { requestBody: json({ type: 'object', required: ['jellyfin_url', 'jellyfin_api_key'], properties: { jellyfin_url: httpUrl, jellyfin_api_key: { type: 'string', minLength: 1 }, jellyfin_user_id: str } }), responses: created } },
    '/api/settings/seerr': { post: { requestBody: json({ type: 'object', required: ['url', 'api_key'], properties: { url: httpUrl, api_key: { type: 'string', minLength: 1 } } }), responses: created } },
    '/api/settings/{kind}': {
      get: { parameters: kindParam, responses: ok({ type: 'array', items: { type: 'object', required: ['id', 'serverName', 'url'], properties: { id: int, serverName: str, url: str, apiKey: str } } }) },
      post: { parameters: kindParam, requestBody: json(server), responses: created },
    },
    '/api/settings/{kind}/{id}': { put: { parameters: [...kindParam, ...idPath()], requestBody: json(server), responses: ok() } },
    '/api/rules': {
      get: { responses: ok({ type: 'array', items: { type: 'object', required: ['id', 'name', 'libraryId'], properties: { id: int, name: str, libraryId: str, isActive: bool, rules: { type: 'array', items: { type: 'object', properties: { id: int, ruleJson: str, section: int, ruleGroupId: int, isActive: bool } } } } } }) },
      post: { requestBody: json({ $ref: '#/components/schemas/RuleGroup' }), responses: created },
      put: { requestBody: json({ allOf: [{ $ref: '#/components/schemas/RuleGroup' }, { type: 'object', required: ['id'] }] }), responses: ok() },
    },
  },
  components: {
    schemas: {
      SettingsUpdate: { type: 'object', properties: { media_server_type: { type: 'string', enum: ['plex', 'jellyfin', 'emby'], nullable: true }, jellyfin_url: httpUrl, jellyfin_api_key: str, jellyfin_user_id: str, seerr_url: httpUrl, seerr_api_key: str, applicationUrl: str, applicationTitle: str, collection_handler_job_cron: str, rules_handler_job_cron: str } },
      Rule: {
        type: 'object', required: ['action', 'firstVal', 'section'], additionalProperties: false,
        properties: {
          operator: { type: 'integer', enum: [0, 1, null], nullable: true },
          action: { type: 'integer', minimum: 0, maximum: 19 },
          firstVal: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'integer', minimum: 0 } },
          lastVal: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'integer', minimum: 0 } },
          customVal: { type: 'object', required: ['ruleTypeId', 'value'], properties: { ruleTypeId: { type: 'integer', minimum: 0, maximum: 4 }, value: str } },
          arrDiskPath: str, username: str, section: { type: 'integer', minimum: 0 },
        },
      },
      RuleGroup: {
        type: 'object', required: ['libraryId', 'name', 'description', 'rules', 'dataType'],
        properties: {
          id: int, libraryId: { type: 'string', minLength: 1 }, name: { type: 'string', minLength: 1 }, description: str, isActive: bool,
          arrAction: { type: 'integer', minimum: 0, maximum: 7 }, useRules: bool, ruleHandlerCronSchedule: nstr, listExclusions: bool, cleanupLeftoverFolders: bool,
          forceSeerr: bool, forceOmbi: bool, dataType: { type: 'string', enum: ['movie', 'show', 'season', 'episode'] },
          radarrSettingsId: int, sonarrSettingsId: int, sportarrSettingsId: int, tagInArr: bool, keepInMaintainerrOnly: bool,
          collection: { type: 'object', properties: { visibleOnHome: bool, visibleOnRecommended: bool, deleteAfterDays: { type: 'integer', minimum: 0 }, manualCollection: bool, manualCollectionName: str, keepLogsForMonths: int } },
          rules: { type: 'array', minItems: 1, items: { $ref: '#/components/schemas/Rule' } },
        },
      },
    },
  },
});

// ---------------------------------------------------------------- Bazarr
const bazarrProfile = { type: 'array', items: { type: 'object', required: ['profileId', 'name', 'items', 'mustContain', 'mustNotContain'], properties: { profileId: int, name: str, cutoff: { type: 'integer', nullable: true }, items: { type: 'array', items: { type: 'object', required: ['id', 'language'], properties: { id: int, language: { type: 'string', pattern: '^[a-z]{2,3}$' }, audio_exclude: { type: 'string', enum: ['True', 'False'] }, audio_only_include: { type: 'string', enum: ['True', 'False'] }, hi: { type: 'string', enum: ['True', 'False'] }, forced: { type: 'string', enum: ['True', 'False'] } } } }, mustContain: { type: 'array' }, mustNotContain: { type: 'array' }, originalFormat: { type: 'integer', nullable: true }, tag: nstr } } };
out('bazarr', {
  openapi: '3.0.3',
  info: info('Bazarr API', '1.6.2', 'morpheus65535/bazarr@bfe4593b04caa16eb4a09c2a233777b0bd7723b6: bazarr/api/system/settings.py (POST form: "settings-<section>-<key>", languages-enabled, languages-profiles JSON, notifications-providers; the route is @hide-den from Bazarr\'s runtime Swagger), bazarr/api/system/languages_profiles.py, bazarr/api/utils.py (X-API-KEY), bazarr/app/config.py (validators).'),
  paths: {
    '/api/system/settings': {
      get: { responses: ok({ type: 'object', required: ['general'], properties: { general: { type: 'object' }, radarr: { type: 'object' }, sonarr: { type: 'object' } } }) },
      post: {
        requestBody: form({
          type: 'object', minProperties: 1, additionalProperties: false,
          patternProperties: { '^settings-(general|radarr|sonarr|opensubtitlescom|subf2m|auth|subsync|translator|proxy|analytics|backup)-[a-z0-9_]+$': { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] } },
          properties: { 'languages-enabled': { type: 'array', items: { type: 'string', pattern: '^[a-z]{2,3}$' } }, 'languages-profiles': { type: 'string', 'x-json-content': bazarrProfile }, 'notifications-providers': { type: 'array', items: str } },
        }),
        responses: { 204: { description: 'saved' } },
      },
    },
    '/api/system/languages/profiles': { get: { responses: ok({ type: 'array', items: { type: 'object', required: ['profileId', 'name'], properties: { profileId: int, name: str } } }) } },
  },
});

// ---------------------------------------------------------------- Cleanuparr
const arrKind = [{ name: 'kind', in: 'path', required: true, schema: { type: 'string', enum: ['radarr', 'sonarr', 'sportarr', 'lidarr', 'readarr', 'whisparr'] } }];
const arrInstance = { type: 'object', required: ['name', 'url', 'apiKey', 'version'], properties: { enabled: bool, name: { type: 'string', minLength: 1 }, url: httpUrl, apiKey: { type: 'string', minLength: 1, not: { pattern: '••••••••' } }, version: { type: 'number', enum: [6, 4, 3, 2, 0.4, 1] }, externalUrl: nstr } };
const dlClient = { type: 'object', required: ['name', 'typeName', 'host'], properties: { enabled: bool, name: { type: 'string', minLength: 1 }, typeName: { type: 'string', enum: ['qBittorrent', 'Deluge', 'Transmission', 'uTorrent', 'rTorrent', 'Sabnzbd'] }, host: { type: 'string', minLength: 1 }, username: nstr, password: { type: 'string', nullable: true, not: { pattern: '••••••••' } }, apiKey: nstr, urlBase: nstr, externalUrl: nstr, downloadDirectorySource: nstr, downloadDirectoryTarget: nstr } };
const strikes = { type: 'object', properties: { maxStrikes: { type: 'integer', minimum: 0, maximum: 65535 }, ignorePrivate: bool, deletePrivate: bool, changeCategory: bool, skipIfNotFoundInClient: bool, patterns: { type: 'array', items: str }, patternMode: str, forceImport: bool, forceImportMaxTries: int } };
out('cleanuparr', {
  openapi: '3.0.3',
  info: info('Cleanuparr API', '2.10.11', 'Cleanuparr/Cleanuparr@9f324ead2a732f3a5ed1ddc36448c661d6b98263 (v2.10.11): code/backend/Cleanuparr.Api/Features/Auth/Controllers/AuthController.cs + Contracts/Requests/{CreateAccount,Login}Request.cs; Features/Arr/Controllers/ArrConfigController.cs + Contracts/Requests/ArrInstanceRequest.cs; Features/DownloadClient/Controllers/DownloadClientController.cs + CreateDownloadClientRequest.cs; Features/QueueCleaner/Controllers/QueueCleanerConfigController.cs + UpdateQueueCleanerConfigRequest.cs; Auth/ApiKeyAuthenticationDefaults.cs; Json/CleanuparrJsonConfiguration.cs (JsonStringEnumConverter); frontend arr-app-meta.ts (version options).'),
  paths: {
    '/api/auth/status': { get: { responses: ok({ type: 'object', required: ['setupCompleted'], properties: { setupCompleted: bool, plexLinked: bool, authBypassActive: bool, oidcEnabled: bool } }) } },
    '/api/auth/setup/account': { post: { requestBody: json({ type: 'object', required: ['username', 'password'], properties: { username: { type: 'string', minLength: 3, maxLength: 50 }, password: { type: 'string', minLength: 8, maxLength: 128 } } }), responses: created } },
    '/api/auth/setup/complete': { post: { responses: ok() } },
    '/api/auth/login': { post: { requestBody: json({ type: 'object', required: ['username', 'password'], properties: { username: str, password: str } }), responses: ok({ type: 'object', required: ['requiresTwoFactor'], properties: { requiresTwoFactor: bool, loginToken: nstr, tokens: { type: 'object', nullable: true, properties: { accessToken: str, refreshToken: str, expiresIn: int } } } }) } },
    '/api/configuration/{kind}': { get: { parameters: arrKind, responses: ok({ type: 'object', required: ['instances'], properties: { id: str, type: str, failedImportMaxStrikes: int, instances: { type: 'array', items: { type: 'object', required: ['name', 'url'], properties: { id: str, enabled: bool, version: { type: 'number' }, name: str, url: str, apiKey: str, externalUrl: nstr } } } } }) } },
    '/api/configuration/{kind}/instances': { post: { parameters: arrKind, requestBody: json(arrInstance), responses: created } },
    '/api/configuration/{kind}/instances/{id}': { put: { parameters: [...arrKind, ...idPath('string')], requestBody: json(arrInstance), responses: ok() } },
    '/api/configuration/download_client': {
      get: { responses: ok({ type: 'object', required: ['clients'], properties: { clients: { type: 'array', items: { type: 'object', required: ['id', 'name', 'typeName'], properties: { id: str, enabled: bool, name: str, typeName: str, type: str, host: nstr, username: nstr, password: nstr, apiKey: nstr, urlBase: nstr } } } } }) },
      post: { requestBody: json(dlClient), responses: created },
    },
    '/api/configuration/download_client/{id}': { put: { parameters: idPath('string'), requestBody: json(dlClient), responses: ok() } },
    '/api/configuration/queue_cleaner': {
      get: { responses: ok({ type: 'object' }) },
      put: { requestBody: json({ type: 'object', properties: { enabled: bool, cronExpression: str, useAdvancedScheduling: bool, failedImport: strikes, downloadingMetadataMaxStrikes: { type: 'integer', minimum: 0 }, errored: strikes, processNoContentId: bool, ignoredDownloads: { type: 'array', items: str } } }), responses: ok() },
    },
  },
});

// ---------------------------------------------------------------- evsiu Media BFF
out('evsiu', {
  openapi: '3.0.3',
  info: info('evsiu Media BFF', 'round 7', 'server/src/app.ts in this repository (GET /healthz, the arr hooks)'),
  paths: {
    '/healthz': { get: { responses: ok() } },
    '/api/hooks/sab/api': { get: { parameters: ['mode', 'output', 'apikey'].map((name) => ({ name, in: 'query', schema: str })), responses: ok() } },
    '/api/hooks/arr': { post: { requestBody: json({ type: 'object', properties: { eventType: str } }), responses: ok() } },
  },
});
console.log('derived specs written');
