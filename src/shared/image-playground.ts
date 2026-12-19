/** Public and admin shapes for the private Image Playground feature. */

import type { ImagePlaygroundCommunityState } from './community-gallery.js';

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
