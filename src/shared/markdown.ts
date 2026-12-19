/**
 * The Markdown parser lives with the inline rich-text tokens in `richtext.ts`.
 * This module re-exports it so callers that think in Markdown blocks have a
 * direct import path.
 */
export * from './richtext.js';
