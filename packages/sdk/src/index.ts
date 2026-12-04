export {
  UniLinkSocial,
  DEFAULT_BASE_URL,
  PROTOCOL_VERSION,
  SDK_VERSION,
  newIdempotencyKey,
  normalizePlatforms,
  type UniLinkSocialOptions,
} from './client.js';
export * from './errors.js';
export * from './types.js';
export {
  resultText,
  parseAccountInfo,
  parseConnectedAccounts,
  parseCampaignTrailer,
  parseCampaignList,
  parseCampaignDetails,
  parseAnalytics,
  parsePagination,
  platformFromDisplay,
} from './parse.js';
