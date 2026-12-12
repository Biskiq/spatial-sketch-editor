import type { DiffuseJob, DiffuseOutcome } from '../diffuse/host';
import type { Epoch, Install, Query, QueryResult, Update } from './types';

export type Request =
	| { kind: 'install'; id: number; update: Update }
	| { kind: 'query'; id: number; epoch: Epoch; queries: readonly Query[] }
	| { kind: 'diffuse'; id: number; epoch: Epoch; job: DiffuseJob }
	| { kind: 'cancel'; id: number };

export type Response =
	| { kind: 'install'; id: number; result: Install }
	| { kind: 'query'; id: number; results: QueryResult[] }
	| { kind: 'diffuse'; id: number; outcome: DiffuseOutcome };
