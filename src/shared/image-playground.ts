/** Public and admin shapes for the private Image Playground feature. */

import type {
  CommunityGalleryVote,
  CommunityGalleryVoteSummary,
  ImagePlaygroundCommunityState,
} from './community-gallery.js';

export type ImageGenerationUnavailableReason = 'disabled' | 'not-configured';

/** The settings one generation actually runs with: the saved profile plus this request. */
export interface ImageWorkflowSettings {
  /** Stable identifier of the active workflow profile. */
  name: string;
  label: string;
  /** Identifier of the profile record; `name` mirrors it for older clients. */
  profileId: string;
  /** Bundled ComfyUI graph this profile writes into. */
  templateId: string;
  modelName: string;
  /** Empty string means the checkpoint's own VAE. */
  vaeName: string;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  samplerName: string;
  scheduler: string;
  denoise: number;
  negativePrompt: string;
  /** 0 leaves the clip alone; n trims the last n clip layers. */
  clipSkip: number;
  seedMin: number;
  seedMax: number;
  outputFormat: 'PNG';
  timeoutSeconds: number;
}

/** The one active workflow configuration an admin edits. */
export interface ImageWorkflowProfile {
  id: string;
  label: string;
  templateId: string;
  checkpoint: string;
  /** Empty string means the checkpoint's own VAE. */
  vae: string;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  samplerName: string;
  scheduler: string;
  denoise: number;
  negativePrompt: string;
  clipSkip: number;
  timeoutSeconds: number;
}

export type ModelFamily = 'sdxl' | 'sd15' | 'sd2' | 'flux' | 'sd3' | 'unknown';

/** How a checkpoint's shape was learned, in decreasing order of confidence. */
export type ShapeSource = 'metadata' | 'filename' | 'none';

/** What this build believes about one checkpoint file. */
export interface CheckpointShape {
  name: string;
  family: ModelFamily;
  /** Native resolution this family samples well at. */
  width: number;
  height: number;
  /** False when this build has no graph that can run this family. */
  supported: boolean;
  source: ShapeSource;
  title?: string;
  /** Anything the admin should know before using this checkpoint. */
  warnings: string[];
}

/** Values this checkpoint's family is normally sampled with. */
export interface RecommendedSettings {
  width: number;
  height: number;
  steps: number;
  cfg: number;
  samplerName: string;
  scheduler: string;
  clipSkip: number;
  negativePrompt: string;
  /** Set when a recommended sampler or scheduler was not offered by the server. */
  warnings: string[];
}

/** What the connected ComfyUI offers, read from its own node definitions. */
export interface ComfyResources {
  checkpoints: string[];
  vaes: string[];
  samplers: string[];
  schedulers: string[];
  /** Numeric ranges the server advertises for its KSampler and latent size widgets. */
  ranges: {
    steps?: { min: number; max: number; step: number };
    cfg?: { min: number; max: number; step: number };
    denoise?: { min: number; max: number; step: number };
    width?: { min: number; max: number; step: number };
    height?: { min: number; max: number; step: number };
  };
  /** Anything this read could not answer. Never empty on a partial success. */
  issues: string[];
  fetchedAt: string;
}

/** Bounds the playground may offer, after the server's ranges meet this build's policy. */
export interface ImageWorkflowLimits {
  width: { min: number; max: number };
  height: { min: number; max: number };
  steps: { min: number; max: number };
  cfg: { min: number; max: number };
  denoise: { min: number; max: number };
  clipSkip: { min: number; max: number };
  timeoutSeconds: { min: number; max: number };
  maxPixels: number;
  negativePromptMax: number;
}

export interface ImageResolutionPreset {
  label: string;
  width: number;
  height: number;
}

/** What a signed-in person may change about their own generation. */
export interface ImagePlaygroundOptions {
  samplers: string[];
  schedulers: string[];
  resolutions: ImageResolutionPreset[];
  limits: ImageWorkflowLimits;
  negativeDefault: string;
  family: ModelFamily;
  native: { width: number; height: number };
  /** False when the model list could not be read, so the panel shows fixed defaults. */
  listAvailable: boolean;
  /** Why the list is unavailable, when it is. */
  listDetail?: string;
}

/** Per-request changes a user may layer on the admin's configuration. */
export interface ImageWorkflowOverrides {
  width?: number;
  height?: number;
  steps?: number;
  cfg?: number;
  samplerName?: string;
  scheduler?: string;
  denoise?: number;
  negativePrompt?: string;
}

/** Metadata for one generated image. Unauthorized users never receive this shape for another owner. */
export interface ImagePlaygroundImage {
  id: string;
  prompt: string;
  seed: number;
  width: number;
  height: number;
  workflowName: string;
  workflowLabel: string;
  modelName: string;
  filename: string;
  fileSize: number;
  createdAt: string;
  savedAt: string | null;
  expiresAt: string | null;
  imageUrl: string;
  /** The image's current Community Gallery contribution, when it has one. */
  community?: ImagePlaygroundCommunityState | null;
  /** Durable tallies for this image, kept even while it is unpublished or blocked. */
  votes: CommunityGalleryVoteSummary;
  /** Flat aliases for the same tallies, mirroring the Community Gallery card. */
  upvotes: number;
  downvotes: number;
  myVote: CommunityGalleryVote | null;
}

/** The server's confirmation plan when a save would meet the per-user cap. */
export interface ImagePlaygroundSavePlan {
  galleryMax: number;
  galleryCount: number;
  pruneCount: number;
  oldest: ImagePlaygroundImage | null;
}

export interface ImagePlaygroundSaveResponse {
  image: ImagePlaygroundImage;
  alreadySaved: boolean;
  prunedCount: number;
}

export interface ImagePlaygroundBootstrap {
  generationAvailable: boolean;
  unavailableReason: ImageGenerationUnavailableReason | null;
  galleryMax: number;
  galleryCount: number;
  recent: ImagePlaygroundImage[];
  workflow: ImageWorkflowSettings;
  /** Bounds and lists for the advanced panel. */
  options: ImagePlaygroundOptions;
}

export interface ImagePlaygroundGallery {
  images: ImagePlaygroundImage[];
  galleryMax: number;
  galleryCount: number;
}

export interface ImagePlaygroundSettings {
  enabled: boolean;
  comfyUrl: string;
  galleryMax: number;
}

/** Result of the admin's "Test generation" run. Nothing is stored. */
export interface ImageWorkflowTestResult {
  ok: boolean;
  ms: number;
  detail: string;
  width?: number;
  height?: number;
}

export interface ImagePlaygroundAdminPayload {
  settings: ImagePlaygroundSettings;
  generationAvailable: boolean;
  unavailableReason: ImageGenerationUnavailableReason | null;
  workflow: ImageWorkflowSettings;
  galleryMaxLimit: number;
  galleryMaxDefault: number;
  /** The editable profile behind `workflow`. */
  profile: ImageWorkflowProfile;
  /** Anything wrong with the saved profile, stated rather than papered over. */
  issues: string[];
  templates: Array<{ id: string; label: string }>;
  limits: ImageWorkflowLimits;
  /** Cached model and sampler lists, or null when they have never been read. */
  resources: ComfyResources | null;
  resourcesStatus: { ok: boolean; checkedAt: string | null; detail: string };
  shape: CheckpointShape | null;
  recommended: RecommendedSettings | null;
  options: ImagePlaygroundOptions;
}

export interface ImageServiceCheck {
  verdict: 'valid' | 'invalid' | 'unknown' | 'empty';
  detail: string;
  status?: number;
  ms: number;
}
