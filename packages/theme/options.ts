export const VULCAN_THEME_IDS = ['vulcan-light', 'vulcan-dark', 'vulcan-command'] as const
export type VulcanThemeId = typeof VULCAN_THEME_IDS[number]
export const skinChoices = ['dsh', 'vulcan-auto', ...VULCAN_THEME_IDS] as const
export type Skin = typeof skinChoices[number]
export interface Appearance { skin: Skin; squareCorners: boolean }
export const appearanceDefaults: Appearance = { skin: 'dsh', squareCorners: false }
