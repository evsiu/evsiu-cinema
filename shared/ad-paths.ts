// The doors of Settings > Ads > Your ads (server/src/ads/adroutes.ts). Kept out of shared/api.ts so they load with Settings, not with the app.
/** a small still of an ad */
export const AD_THUMB = '/api/ads/thumb/:id';
/** admin: GET = ads + imports; `/:id/rename` (POST {name}), DELETE `/:id` */
export const ADMIN_ADS = '/api/admin/ads';
/** admin: POST {name, bytes} starts an import; then `/:job/chunk?offset=` (raw bytes), `/:job/done`; DELETE `/:job` cancels / dismisses */
export const ADMIN_AD_UPLOADS = '/api/admin/ads/uploads';
