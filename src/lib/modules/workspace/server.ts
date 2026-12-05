export type { Item, NewItem } from './adapters/d1/schema';
// Also on the client barrel. The settings shell renders the list; the `/app/settings` index needs
// only where to send someone, and importing the client barrel from a server load would drag every
// Svelte component in this module along with it.
export {
	defaultSettingsSection,
	settingsSections,
	type SettingsSection
} from './domain/settings-sections';
