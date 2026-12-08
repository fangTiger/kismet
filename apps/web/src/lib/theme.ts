export const themes = ['system', 'light', 'dark'] as const;
export type Theme = (typeof themes)[number];

export const themeCookie = 'kismet-theme';

export function resolveTheme(value: string | undefined): Theme {
  return value === 'light' || value === 'system' ? value : 'dark';
}
