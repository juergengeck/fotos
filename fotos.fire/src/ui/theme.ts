/**
 * Cinema CI palette for Fire TV — deep slate-navy surfaces with logo red focus,
 * matching the `fotos-tv` dark skin in `@refinio/ui.theme` and `fotos.expo`.
 */
export const fireTvColors = {
  /** Primary brand / focus fill (logo red, `--accent` in `fotos-tv`). */
  accent: '#dc2626',
  /** Stronger red for borders and active chrome (`--accent-hover`). */
  accentStrong: '#b91c1c',
  /** Vivid red focus outline and indicators on dark slate-navy. */
  accentBright: '#ef4444',
  /** High-contrast light red for small eyebrow labels and HUD text on dark surfaces. */
  accentText: '#f87171',
  /** Crisp rim around solid red focused buttons. */
  accentFocusBorder: '#fca5a5',
  /** Soft light-rose text on red-tinted surfaces and focused cards. */
  accentOnTint: '#fee2e2',
  /** Muted warm-rose subtitle text on focused cards and rows. */
  accentOnTintMuted: '#f5c2c7',
  /** Deep crimson-tinted surface for focused tiles and rows on dark slate. */
  accentSurface: '#2c171d',
  /** Stronger crimson surface for active buttons and pills. */
  accentSurfaceActive: '#3a181d',
  /** Translucent dark crimson pill surface for gallery badges. */
  accentBadgeBg: '#3a181de6',
  /** Muted crimson border for inactive accent boxes and meters. */
  accentBorderMuted: '#991b1b',
  /** High-contrast foreground on solid red accent fill (`--ink-on-accent`). */
  inkOnAccent: '#ffffff',

  /** Semantic success/connected status (`--success` in `fotos-tv` dark). */
  success: '#4ade80',
  successSurface: '#162d22',
  successBorder: '#2f6f4c',
  successText: '#bbf7d0',
} as const;
