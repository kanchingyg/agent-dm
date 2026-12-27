/** Matches #text max-height in public/index.html and resizeText in public/app.js. */
export const COMPOSER_MAX_PX = 200;

export function composerBoxHeight(scrollHeight: number, pad = 2, max = COMPOSER_MAX_PX): number {
  return Math.min(scrollHeight + pad, max);
}

export function composerScrolls(scrollHeight: number, pad = 2, max = COMPOSER_MAX_PX): boolean {
  return scrollHeight + pad > max;
}