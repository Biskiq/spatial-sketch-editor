import type { DiffuseJob, DiffuseOutcome } from '../diffuse/host';
import type { TraceJob, TraceOutcome } from '../transport/host';
import type { Epoch, Install, Query, QueryResult, Update } from './types';

export type Request =
	| { kind: 'install'; id: number; update: Update }
	| { kind: 'query'; id: number; epoch: Epoch; queries: readonly Query[] }
	| { kind: 'diffuse'; id: number; epoch: Epoch; job: DiffuseJob }
	| { kind: 'trace'; id: number; epoch: Epoch; job: TraceJob }
	| { kind: 'cancel'; id: number };

export type Response =
	| { kind: 'install'; id: number; result: Install }
	| { kind: 'query'; id: number; results: QueryResult[] }
	| { kind: 'diffuse'; id: number; outcome: DiffuseOutcome }
	/** G3 passes: every non-final pass arrives with `final: false` under the same id. */
	| { kind: 'trace'; id: number; outcome: TraceOutcome; final: boolean };
