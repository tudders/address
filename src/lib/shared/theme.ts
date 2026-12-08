// Colour theme selection. The resolution rule is duplicated in the pre-paint script in
// `src/app.html`, which has to run before any module loads to avoid a light flash on dark
// devices -- keep the two in step.

export type Theme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'address-theme';

/** An explicit choice the reader made, or `null` when they have not chosen and the OS decides. */
export function parseStoredTheme(value: string | null | undefined): Theme | null {
	return value === 'light' || value === 'dark' ? value : null;
}

export function resolveTheme(stored: Theme | null, prefersDark: boolean): Theme {
	return stored ?? (prefersDark ? 'dark' : 'light');
}

export function oppositeTheme(theme: Theme): Theme {
	return theme === 'dark' ? 'light' : 'dark';
}
