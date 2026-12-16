import type { DiffuseJob, DiffuseOutcome } from '../diffuse/host';
import type { TraceJob, TraceOutcome } from '../transport/host';
import type { Epoch, Install, MeshBytes, Query, QueryResult, SolidMedium, Update } from './types';
import type { SolidExitTable } from './solid-exit-table';

export type Request =
	| {
			kind: 'upload-meshes';
			id: number;
			uploadId: number;
			epoch: Epoch;
			meshes: readonly MeshBytes[];
	  }
	| {
			kind: 'install';
			id: number;
			update: Update;
			/** Geometry keys already staged by `upload-meshes` for this epoch. */
			stagedMeshKeys?: readonly string[];
	  }
	| { kind: 'query'; id: number; epoch: Epoch; queries: readonly Query[] }
	| {
			kind: 'solid-table';
			id: number;
			epoch: Epoch;
			mesh: string;
			medium: SolidMedium;
			materialIndices: readonly number[];
	  }
	| { kind: 'diffuse'; id: number; epoch: Epoch; job: DiffuseJob }
	| { kind: 'trace'; id: number; epoch: Epoch; job: TraceJob }
	| { kind: 'cancel'; id: number; uploadId?: number };

export type Response =
	| {
			kind: 'upload-meshes';
			id: number;
			uploadId: number;
			ok: boolean;
			reason?: string;
	  }
	| { kind: 'install'; id: number; result: Install }
	| { kind: 'query'; id: number; results: QueryResult[] }
	| {
			kind: 'solid-table';
			id: number;
			table: SolidExitTable | null;
			reason?: string;
	  }
	| { kind: 'diffuse'; id: number; outcome: DiffuseOutcome }
	/** G3 passes: every non-final pass arrives with `final: false` under the same id. */
	| { kind: 'trace'; id: number; outcome: TraceOutcome; final: boolean }
	/** Sent only after a cancelled job's execution has actually settled. */
	| { kind: 'cancel-ack'; id: number };
