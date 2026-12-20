/**
 * I2 · product recipes served by the production optical scene worker over the
 * four bounded message families. Inputs and outputs are structured payloads;
 * the recipe name and version identify both sides of one contract.
 */
import type { DiffuseJob, DiffuseOutcome } from '../diffuse/host';
import type { CausticJob } from '../g4/caustic-producer';
import type { CausticResidentOutcome } from '../g4/resident-generation';
import type { TraceJob, TraceOutcome } from '../transport/host';
import type { SolidExitTable } from './solid-exit-table';
import type { Epoch, Install, MeshBytes, Query, QueryResult, SolidMedium, Update } from './types';

/** Scene manifest version; a changed packing refuses an older realm's install. */
export const SCENE_MANIFEST_VERSION = 'v1-scene/2';

export const SCENE_RECIPES = {
	query: { name: 'v1-query', version: '1' },
	solidTable: { name: 'g3-solid-table', version: '1' },
	diffuse: { name: 'd1-diffuse', version: '1' },
	trace: { name: 'g3-trace', version: '1' },
	caustic: { name: 'g4-caustic', version: '1' },
	causticGeneration: { name: 'g4-caustic-generation', version: '1' },
} as const;

/** Page numbers available to a streamed recipe (G3 passes publish one payload each). */
export const SCENE_PAGE_RANGE: readonly [number, number] = [0, 1 << 20];

/** InstallSnapshot content: the update without its meshes, then the transferred meshes. */
export type SceneContent = { readonly update: Update; readonly meshes: readonly MeshBytes[] };
export type SceneInstallDetail = Install;

export type QueryInput = { readonly epoch: Epoch; readonly queries: readonly Query[] };
export type QueryOutput = { readonly results: QueryResult[] };

export type SolidTableInput = {
	readonly epoch: Epoch;
	readonly mesh: string;
	readonly medium: SolidMedium;
	readonly materialIndices: readonly number[];
};
export type SolidTableOutput = { readonly table: SolidExitTable | null; readonly reason?: string };

export type DiffuseInput = { readonly epoch: Epoch; readonly job: DiffuseJob };
export type DiffuseOutput = { readonly outcome: DiffuseOutcome };

export type TraceInput = { readonly epoch: Epoch; readonly job: TraceJob };
export type TraceOutput = { readonly outcome: TraceOutcome };

export type CausticCapacitySync = {
	readonly limits: {
		readonly gpu: number;
		readonly cpu: number;
		readonly unified?: number;
	};
	readonly externalUsed: {
		readonly gpu: number;
		readonly cpu: number;
	};
};

export type CausticInput = {
	readonly epoch: Epoch;
	readonly job: CausticJob;
	/** Synchronized per-Canvas limits and non-caustic usage so worker enforces one joint UMA cap. */
	readonly capacitySync?: CausticCapacitySync;
};
export type CausticOutput = { readonly outcome: CausticResidentOutcome };

export type CausticGenerationInput = {
	readonly epoch: Epoch;
	readonly operation: 'release';
	readonly generationId: string;
};
export type CausticGenerationOutput = {
	readonly released: boolean;
	readonly generationId: string;
};
