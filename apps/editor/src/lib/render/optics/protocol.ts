import type { Epoch, Install, Query, QueryResult, Update } from './types';

export type Request =
	| { kind: 'install'; id: number; update: Update }
	| { kind: 'query'; id: number; epoch: Epoch; queries: readonly Query[] }
	| { kind: 'cancel'; id: number };

export type Response =
	| { kind: 'install'; id: number; result: Install }
	| { kind: 'query'; id: number; results: QueryResult[] };
