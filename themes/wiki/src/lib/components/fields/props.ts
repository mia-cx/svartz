import type { IndexEntry, VaultView } from '@svartz/core';

/** What a field kind's component gets: the value and settings its kind read, and the page they are on. */
export interface FieldProps<Value = unknown, Settings = unknown> {
	readonly value: Value;
	readonly settings: Settings;
	/** The field's label, which already heads the value. */
	readonly label: string;
	readonly entry: IndexEntry;
	readonly vault: VaultView;
}
