export const COMPOSER_LINE_PX = 22;
export const COMPOSER_PAD_PX = 2;
export const COMPOSER_MAX_LINES = 3;
export const COMPOSER_DESKTOP_MAX_PX = 200;

/** Max composer height, padding included: 3 lines, capped at ~40vh on narrow viewports. */
export function composerMaxPx(viewportHeight: number, mobile: boolean): number {
  const vhCap = Math.floor(viewportHeight * 0.4);
  const lineCap = COMPOSER_LINE_PX * COMPOSER_MAX_LINES;
  if (mobile) return Math.min(vhCap, lineCap);
  return Math.min(COMPOSER_DESKTOP_MAX_PX, lineCap);
}

export function composerBoxHeight(scrollHeight: number, pad = COMPOSER_PAD_PX, max: number): number {
  return Math.min(scrollHeight + pad, max);
}

export function composerScrolls(scrollHeight: number, pad = COMPOSER_PAD_PX, max: number): boolean {
  return scrollHeight + pad > max;
}