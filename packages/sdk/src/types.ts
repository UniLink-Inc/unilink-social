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
// Every result carries `text`: the tool's answer exactly as the server wrote it. The other fields are read from that text
// (the server answers in text, with machine-readable lines at the end of the post tools' answers).

export interface ToolContent {
  type: string;
  text?: string;
  [key: string]: unknown;
}

/** A tool's result as the server sent it. */
export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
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

export interface ConnectedAccounts {
  accounts: ConnectedAccount[];
  /** Platforms the server reports as NOT connected. */
  notConnected: Platform[];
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
  /** ISO 8601 UTC, when scheduled. */
  scheduledAt?: string;
  text: string;
}

export interface PostResult extends CampaignRef {
  /** true when this idempotencyKey was used before: nothing was posted again. */
  idempotentReplay: boolean;
  /** The key sent with the call (yours, or the one the SDK generated). */
  idempotencyKey: string;
  platforms: PlatformResult[];
}

export interface CampaignPostSummary {
  platform: string;
  status: string;
  url?: string;
}

export interface CampaignSummary {
  id: number;
  title: string;
  /** Draft, Scheduled, Completed or Failed. */
  status: string;
  platforms: string[];
  /** As the server prints it: yyyy-MM-dd HH:mm on the profile's clock. */
  createdAt: string;
  /** ISO 8601 UTC, or "yyyy-MM-dd HH:mm (profile time)" for older campaigns. */
  scheduledAt?: string;
  posts: CampaignPostSummary[];
}

export interface CampaignList {
  campaigns: CampaignSummary[];
  total?: number;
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
}

export interface CampaignPostDetails {
  platform: string;
  postId?: number;
  status?: string;
  url?: string;
  error?: string;
  metrics?: PostMetrics;
}

export interface CampaignDetails {
  campaignId: number;
  title: string;
  status: string;
  scheduledAt?: string;
  posts: CampaignPostDetails[];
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
  text: string;
}

export interface BrandBrief {
  text: string;
}

export interface UploadedMedia {
  url: string;
  type: 'image' | 'video';
  bytes: number;
  contentType: string;
}
