/** Builds the aerial table of a sky while the sky's own worker builds its field. */
import { buildAerialTable, type AerialTable } from './atmosphere/spectral/aerial';
import type { RecipeTables } from './atmosphere/spectral/multiple';
import type { AerialWork } from './atmosphere/spectral/world';

export type AerialRequest = {
	readonly id: number;
	/** Absent when they are those of the last request. */
	readonly tables?: RecipeTables;
	readonly work: Omit<AerialWork, 'tables'>;
};
export type AerialReply = { readonly id: number; readonly aerial: AerialTable | null };

const scope = globalThis as unknown as {
	onmessage: ((event: { readonly data: AerialRequest }) => void) | null;
	postMessage(message: AerialReply, transfer: Transferable[]): void;
};
let known: RecipeTables | null = null;

scope.onmessage = ({ data: { id, tables, work } }) => {
	known = tables ?? known;
	try {
		const aerial = buildAerialTable(known!, work.sun, work.moon, work.options);
		scope.postMessage({ id, aerial }, [aerial.data.buffer as ArrayBuffer]);
	} catch {
		scope.postMessage({ id, aerial: null }, []);
	}
};
