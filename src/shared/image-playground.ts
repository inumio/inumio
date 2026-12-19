/** Public and admin shapes for the private Image Playground feature. */

import type {
  CommunityGalleryVote,
  CommunityGalleryVoteSummary,
  ImagePlaygroundCommunityState,
} from './community-gallery.js';

export type ImageGenerationUnavailableReason = 'disabled' | 'not-configured';

export interface ImageWorkflowSettings {
  /** Stable identifier of the bundled ComfyUI workflow. */
  name: string;
  label: string;
  modelName: string;
  vaeName: string;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  samplerName: string;
  scheduler: string;
  denoise: number;
  negativePrompt: string;
  seedMin: number;
  seedMax: number;
  outputFormat: 'PNG';
  timeoutSeconds: number;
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

export interface ImagePlaygroundAdminPayload {
  settings: ImagePlaygroundSettings;
  generationAvailable: boolean;
  unavailableReason: ImageGenerationUnavailableReason | null;
  workflow: ImageWorkflowSettings;
  galleryMaxLimit: number;
  galleryMaxDefault: number;
}

export interface ImageServiceCheck {
  verdict: 'valid' | 'invalid' | 'unknown' | 'empty';
  detail: string;
  status?: number;
  ms: number;
}
