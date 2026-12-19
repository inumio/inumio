/** Public, member and administrator shapes for the Community Gallery. */

import type { PublicUser } from './types.js';

export type CommunityGallerySort = 'shuffle' | 'newest' | 'oldest' | 'popular';

export const COMMUNITY_GALLERY_SORTS: readonly CommunityGallerySort[] = [
  'shuffle',
  'newest',
  'oldest',
  'popular',
];

export const COMMUNITY_GALLERY_DEFAULT_SORT: CommunityGallerySort = 'newest';
export const COMMUNITY_GALLERY_MAX_MIN = 1;
export const COMMUNITY_GALLERY_MAX_DEFAULT = 200;
export const COMMUNITY_GALLERY_MAX_LIMIT = 500;

/** Where a private image stands in the Community Gallery. */
export type CommunityGalleryContributionState = 'published' | 'unpublished' | 'blocked';

export interface CommunityGallerySettings {
  enabled: boolean;
  membersCanShare: boolean;
  defaultSort: CommunityGallerySort;
  maxImages: number;
}

/** Owner-facing state attached to a saved private image. */
export interface ImagePlaygroundCommunityState {
  contributionId: string;
  state: CommunityGalleryContributionState;
}

export type CommunityGalleryVote = 'up' | 'down';

/**
 * Vote tallies that belong to the image itself. They survive unpublishing and
 * re-sharing, so a private card keeps its stats after the public card is withdrawn.
 */
export interface CommunityGalleryVoteSummary {
  up: number;
  down: number;
  /** The viewing account's current vote, or null when they have not voted. */
  mine: CommunityGalleryVote | null;
}

export function emptyCommunityGalleryVotes(): CommunityGalleryVoteSummary {
  return { up: 0, down: 0, mine: null };
}

/** The status/hint read: enough for the top-bar icon, the page header and private cards. */
export interface CommunityGalleryStatus {
  available: boolean;
  settings: CommunityGallerySettings;
  /** Whether this account may create or republish contributions at all. */
  canShare: boolean;
  /** Whether the published listing is below the administrator's limit right now. */
  hasRoom: boolean;
  publishedCount: number;
  /** The member's explicit saved mode, or null when following the installation default. */
  sortPreference: CommunityGallerySort | null;
  /** The mode that currently applies: the preference, else the administrator default. */
  sort: CommunityGallerySort;
  /** True when a published contribution newer than this account's last view exists. */
  hasNew: boolean;
}

export interface CommunityGalleryViewer {
  isOwner: boolean;
  /** Owner or administrator: may take the card down from the public page. */
  canRemove: boolean;
  /** Administrator who is not the owner: removal blocks re-sharing. */
  canBlock: boolean;
  /** Owner only: may permanently delete the private image and its file. */
  canDeletePermanently: boolean;
}

/** One card on the public page. Contains no paths, file names or private account data. */
export interface CommunityGalleryCard {
  /** Contribution id, used for removal and content routes. */
  id: string;
  imageUrl: string;
  downloadUrl: string;
  prompt: string;
  seed: number;
  /** When it was added to the Community Gallery, not when it was generated. */
  addedAt: string;
  contributor: PublicUser;
  viewer: CommunityGalleryViewer;
  /** The image's durable vote tallies and this viewer's own vote, if any. */
  votes: CommunityGalleryVoteSummary;
  /** Flat convenience aliases for the same tallies. */
  upvotes: number;
  downvotes: number;
  myVote: CommunityGalleryVote | null;
}

export interface CommunityGalleryListing {
  items: CommunityGalleryCard[];
  /**
   * Server-issued marker for exactly the snapshot in `items`. The page posts this back
   * after it has rendered and become visible, so an item arriving during the load stays
   * unread.
   */
  marker: number;
  status: CommunityGalleryStatus;
}

export interface CommunityGalleryAdminItem {
  id: string;
  /** Admin-only content route, so a blocked image can be reviewed without publishing it. */
  imageUrl: string;
  prompt: string;
  seed: number;
  contributor: PublicUser;
  /** The contribution's current (last published) added date. */
  addedAt: string;
  blockedAt: string | null;
  blockedBy: PublicUser | null;
}

export interface CommunityGalleryAdminPayload {
  settings: CommunityGallerySettings;
  publishedCount: number;
  maxImagesMin: number;
  maxImagesDefault: number;
  maxImagesLimit: number;
  blocked: CommunityGalleryAdminItem[];
}

export type CommunityGalleryEventReason = 'items' | 'settings' | 'preference' | 'seen' | 'votes';

/** What a share/unshare/block or allocation change asks live clients to do. */
export interface CommunityGalleryEvent {
  reason: CommunityGalleryEventReason;
  available: boolean;
}
