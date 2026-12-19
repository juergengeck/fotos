export const palette = {
  accent: '#dc2626',
  accentSoft: '#fee2e2',
  accentStrong: '#b91c1c',
  background: '#f5f5f5',
  surface: '#ffffff',
  surfaceMuted: '#efefef',
  text: '#171717',
  textMuted: '#616161',
  border: '#dcdcdc',
  danger: '#b84a2c',
  warning: '#b46c11',
  info: '#2d6aa1',
  darkBackground: '#121212',
  darkSurface: '#1d1d1d',
  darkSurfaceMuted: '#282828',
  darkText: '#f5f5f5',
  darkTextMuted: '#b8b8b8',
  darkBorder: '#383838',
};

export function screenBackground(isDark: boolean): string {
  return isDark ? palette.darkBackground : palette.background;
}

export function cardBackground(isDark: boolean): string {
  return isDark ? palette.darkSurface : palette.surface;
}

export function mutedCardBackground(isDark: boolean): string {
  return isDark ? palette.darkSurfaceMuted : palette.surfaceMuted;
}

export function borderColor(isDark: boolean): string {
  return isDark ? palette.darkBorder : palette.border;
}

export function textColor(isDark: boolean): string {
  return isDark ? palette.darkText : palette.text;
}

export function mutedTextColor(isDark: boolean): string {
  return isDark ? palette.darkTextMuted : palette.textMuted;
}
