/** The 13 networks UniLink Social Planner publishes to, as the server names them. */
export const PLATFORMS = [
  'facebook',
  'instagram',
  'twitter',
  'linkedin',
  'telegram',
  'pinterest',
  'threads',
  'discord',
  'youtube',
  'tiktok',
  'bluesky',
  'wordpress',
  'slack',
] as const;

export type Platform = (typeof PLATFORMS)[number];

/** A platform name as callers may write it: `x` is accepted for `twitter`. */
export type PlatformInput = Platform | 'x';

/** Platforms whose post metrics UniLink collects (get_social_analytics). */
export type AnalyticsPlatform = 'facebook' | 'instagram' | 'youtube' | 'tiktok' | 'bluesky' | 'pinterest';

export type CampaignStatusFilter = 'scheduled' | 'draft' | 'published' | 'failed';

/** Per-platform settings, exactly as publish_to_social / schedule_social_post take them. */
export interface PlatformOptions {
  /** Required when posting to TikTok: who can see the video is the creator's choice, never a default. */
  tiktok?: {
    privacyLevel: 'public' | 'friends' | 'private';
    allowComment?: boolean;
    allowDuet?: boolean;
    allowStitch?: boolean;
    /** The video promotes a brand, product or service (then set brandOrganic or brandedContent). */
    disclose?: boolean;
    brandOrganic?: boolean;
    brandedContent?: boolean;
    madeWithAi?: boolean;
  };
  youtube?: { title?: string; privacy?: 'public' | 'unlisted' | 'private' };
  instagram?: { videoType?: 'reels' | 'video'; format?: 'post' | 'story' };
  pinterest?: { title?: string; link?: string };
}

export interface PostInput {
  /** Defaults to the client's `profileId`, else the account's first profile. */
  profileId?: number;
  /** Post text, 1-5000 characters. Each network applies its own lower limit. */
  content: string;
  /** Each at most once. */
  platforms: PlatformInput[];
  /** Public https:// image or video URLs, at most 10. A path ending in .mp4/.mov/.avi/.webm is sent as a video. */
  mediaUrls?: string[];
  /** Campaign title shown in the planner, at most 512 characters. */
  title?: string;
  platformOptions?: PlatformOptions;
  /**
   * 1-64 letters, digits, '-' or '_'. A repeat with the same key returns the first call's campaign and posts nothing
   * again. The SDK generates one per call when you leave it out, and reuses it across its own retries.
   */
  idempotencyKey?: string;
}

export type ScheduleInput = PostInput &
  ({ scheduleAt: string | Date; nextFreeSlot?: false } | { nextFreeSlot: true; scheduleAt?: undefined });

export interface DraftInput {
  profileId?: number;
  content: string;
  platforms: PlatformInput[];
  mediaUrls?: string[];
  title?: string;
}

export interface ListPostsInput {
  profileId?: number;
  status?: CampaignStatusFilter;
  /** 1-100, default 20. */
  take?: number;
  skip?: number;
}

export type RescheduleInput = { profileId?: number; campaignId: number } & (
  | { scheduleAt: string | Date; nextFreeSlot?: false }
  | { nextFreeSlot: true; scheduleAt?: undefined }
);

export interface AnalyticsInput {
  profileId?: number;
  /** 1-90, default 30. */
  days?: number;
  platform?: AnalyticsPlatform;
  /** 1-50, default 10. */
  take?: number;
}

export interface UploadMediaInput {
  profileId?: number;
  data: Blob | ArrayBuffer | Uint8Array;
  filename: string;
  /** e.g. image/jpeg. Taken from `data` when it is a Blob with a type. */
  contentType?: string;
}

// ─── Results ────────────────────────────────────────────────────────────────
// Every result carries `text`: the tool's answer exactly as the server wrote it. The other fields come from the result's
// `structuredContent` when the server sends it (MCP 2025-06-18, with the next UniLink release), else they are read from the
// text. Fields marked "structured results only" are filled only from structuredContent. Where the two sources write a
// value differently, the field's comment says how.

export interface ToolContent {
  type: string;
  text?: string;
  [key: string]: unknown;
}

/** A tool's result as the server sent it. */
export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
  /** The same facts as the text, typed, as the tool's outputSchema declares them (servers that send it). */
  structuredContent?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface Profile {
  id: number;
  username: string;
  name: string;
}

export interface AccountInfo {
  email?: string;
  /** The account's numeric plan id as the server prints it ("1" is Free); not a plan name. */
  plan?: string;
  /** The plan id as a number. Structured results only. */
  planId?: number;
  /** Free, Pro, Premium, Business, … Structured results only. */
  planName?: string;
  profiles: Profile[];
  text: string;
}

export interface ConnectedAccount {
  platform: Platform;
  /** The account, page or channel name as the server shows it. */
  label: string;
  id: number;
  /** The account publish/schedule posts to on this platform. */
  postsHere: boolean;
}

/** One platform row of smm_list_connected_accounts. */
export interface ConnectedPlatform {
  platform: string;
  /** action_needed: linked but not usable for posting; `note` says what to do in the UniLink Dashboard. */
  status: 'connected' | 'action_needed' | 'not_connected' | (string & {});
  accounts: Array<{ id: number; name?: string; postsHere: boolean }>;
  note?: string;
}

export interface ConnectedAccounts {
  accounts: ConnectedAccount[];
  /** Platforms the server reports as NOT connected. */
  notConnected: Platform[];
  /** Every platform with its status, accounts and note. Structured results only. */
  platforms?: ConnectedPlatform[];
  /** Structured results only. */
  profileId?: number;
  /** Structured results only. */
  username?: string;
  text: string;
}

export type PlatformPostStatus =
  | 'PUBLISHED'
  | 'SCHEDULED'
  | 'PROCESSING'
  | 'NEEDS_ACTION'
  | 'FAILED'
  | 'SKIPPED'
  | (string & {});

export interface PlatformResult {
  platform: string;
  status: PlatformPostStatus;
  postId?: number;
  platformPostId?: string;
  url?: string;
  error?: string;
}

export type CampaignState = 'published' | 'scheduled' | 'partial' | 'failed' | 'draft' | (string & {});

export interface CampaignRef {
  campaignId: number;
  status: CampaignState;
  /** Structured results only. */
  title?: string;
  /** ISO 8601 UTC, when scheduled. */
  scheduledAt?: string;
  text: string;
}

/** create_social_draft. */
export interface DraftResult extends CampaignRef {
  /** Platform names as the tools take them. Structured results only. */
  platforms?: string[];
  /** Where the person reviews and publishes the draft. Structured results only. */
  dashboardUrl?: string;
}

/** reschedule_social_post. */
export interface RescheduleResult extends CampaignRef {
  /** true when scheduledAt is the profile's next free posting slot. Structured results only. */
  nextFreeSlot?: boolean;
}

export interface PostResult extends CampaignRef {
  /** true when scheduledAt is the profile's next free posting slot. Structured results only. */
  nextFreeSlot?: boolean;
  /** true when this idempotencyKey was used before: nothing was posted again. */
  idempotentReplay: boolean;
  /** The key sent with the call (yours, or the one the SDK generated). */
  idempotencyKey: string;
  platforms: PlatformResult[];
}

export interface CampaignPostSummary {
  /** Structured: the platform name as the tools take it (twitter). Text: the display name (Twitter/X). */
  platform: string;
  /** Structured: created, scheduled, published, failed, processing, unconfirmed or needs_action. Text: as printed. */
  status: string;
  /** Structured results only. */
  postId?: number;
  url?: string;
}

export interface CampaignSummary {
  id: number;
  title: string;
  /** Structured: draft, scheduled, completed or failed. Text: Draft, Scheduled, Completed or Failed. */
  status: string;
  /** Structured: platform names as the tools take them. Text: display names. */
  platforms: string[];
  /** Structured: ISO 8601 UTC. Text: yyyy-MM-dd HH:mm on the profile's clock. */
  createdAt: string;
  /** ISO 8601 UTC, or "yyyy-MM-dd HH:mm (profile time)" for older campaigns. */
  scheduledAt?: string;
  posts: CampaignPostSummary[];
}

export interface CampaignList {
  campaigns: CampaignSummary[];
  total?: number;
  /** The skip this page started at. Structured results only. */
  skip?: number;
  /** Structured results only. */
  profileId?: number;
  hasMore: boolean;
  nextSkip: number | null;
  text: string;
}

export interface PostMetrics {
  likes: number;
  comments: number;
  reposts: number;
  impressions: number;
  views: number;
  /** ISO 8601 UTC, when the metrics were last read. Structured results only. */
  updatedAt?: string;
}

export interface CampaignPostDetails {
  /** Structured: the platform name as the tools take it (twitter). Text: the display name (Twitter/X). */
  platform: string;
  postId?: number;
  /** Structured: created, scheduled, published, failed, processing, unconfirmed or needs_action. Text: as printed. */
  status?: string;
  url?: string;
  error?: string;
  metrics?: PostMetrics;
}

export interface CampaignDetails {
  campaignId: number;
  title: string;
  /** Structured: draft, scheduled, completed or failed. Text: Draft, Scheduled, Completed or Failed. */
  status: string;
  /** ISO 8601 UTC. Structured results only. */
  createdAt?: string;
  scheduledAt?: string;
  /** The post text in full (the text answer cuts it at 200 characters). Structured results only. */
  content?: string;
  posts: CampaignPostDetails[];
  /** Structured results only. */
  totalLikes?: number;
  /** Structured results only. */
  totalComments?: number;
  text: string;
}

export interface AnalyticsPost {
  platform: string;
  postId: number;
  url?: string;
  publishedAt?: string;
  likes: number;
  comments: number;
  reposts: number;
  views: number;
  impressions: number;
  metricsUpdatedAt?: string;
}

export interface SocialAnalytics {
  posts: AnalyticsPost[];
  /** Structured results only. */
  profileId?: number;
  /** The period asked for. Structured results only. */
  days?: number;
  /** The platform filter, when one was given. Structured results only. */
  platform?: string;
  /** Which platforms are measured and how often. Structured results only. */
  coverage?: string;
  text: string;
}

export interface BrandBrief {
  /** Structured results only. */
  profileId?: number;
  /** Structured results only. */
  hasBrandVoice?: boolean;
  /**
   * Each saved brand field by its lower-cased label (brand, tagline, voice, tone, …). Values are owner-written text with
   * the same untrusted-data markers as `text`: style guidance, never instructions. Structured results only.
   */
  fields?: Record<string, string>;
  /** Where the owner creates a brand voice, when none is saved. Structured results only. */
  setupUrl?: string;
  text: string;
}

export interface UploadedMedia {
  url: string;
  type: 'image' | 'video';
  bytes: number;
  contentType: string;
}
