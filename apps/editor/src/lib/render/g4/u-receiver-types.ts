/**
 * G4 Stage 3b · explicit directional U receiver contracts.
 *
 * An explicit U deposit keeps exact incident directions, sides, event families
 * and source identities. The store is a bounded spatial support with one
 * resolved response descriptor per entry; evaluation delegates each source to
 * the Stage 4a exact response evaluator and never builds an inseparable
 * multi-source aggregate.
 */
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import type { Point2, Polygon2 } from './chart-geometry';
import type {
	DiffuseResponseFamily,
	ResponseDescriptor,
	ResponseSpanQuery,
} from './response-types';

import type { UReceiverTable } from './u-receiver-table';

export const U_RECEIVER_STORE_CONTRACT = 'g4-u-receiver-store/v1' as const;
export const U_RECEIVER_QUERY_CONTRACT = 'g4-u-receiver-query/v1' as const;

export type UReceiverCoverageState = 'supported' | 'sampled-zero' | 'unavailable';
export type UReceiverSide = 'front' | 'back';

export type UReceiverSupport =
	| {
			readonly kind: 's1-chart';
			readonly chartKey: string;
			readonly chartId?: string;
			readonly chartAreaScaleM2: number;
			/** Simple nondegenerate covered support polygon in chart coordinates. */
			readonly polygon: Polygon2;
	  }
	| {
			readonly kind: 'triangle-barycentric';
			readonly chartKey?: string;
			readonly occurrencePath: string;
			readonly activeRange: number;
			readonly group: number;
			readonly triangle: number;
			readonly side: UReceiverSide;
			/** Polygon in barycentric `(b0, b1)` coordinates inside the triangle domain. */
			readonly polygon: Polygon2;
	  };

export type UReceiverStoreIdentity = {
	readonly snapshotKey: string;
	readonly partitionGeneration: string;
	readonly fieldGeneration: string;
	readonly responseGeneration: string;
	readonly materialGeneration: string;
	readonly frameGeneration: string;
};

export type UReceiverIdentity = UReceiverStoreIdentity & {
	readonly leafId: string;
};

export type UReceiverPoint =
	| {
			readonly kind: 's1-chart';
			readonly chartKey: string;
			readonly chartId?: string;
			readonly point: Point2;
			readonly side: UReceiverSide;
			readonly leafId: string;
	  }
	| {
			readonly kind: 'triangle-barycentric';
			readonly chartKey?: string;
			readonly occurrencePath: string;
			readonly activeRange: number;
			readonly group: number;
			readonly triangle: number;
			readonly side: UReceiverSide;
			readonly barycentric: Vec3;
			readonly leafId: string;
	  };

export type UReceiverEventBase = {
	readonly eventId: string;
	readonly sourceId: string;
	readonly family: DiffuseResponseFamily;
	readonly side: UReceiverSide;
	/** Unit local direction toward the preceding light-side vertex (z > 0). */
	readonly direction: Vec3;
	readonly power: number;
};

export type UReceiverIncidentEvent =
	| (UReceiverEventBase & { readonly kind: 'rgb'; readonly linearRgb: Rgb })
	| (UReceiverEventBase & {
			readonly kind: 'spectral';
			readonly wavelengthNm: number;
			readonly measure: number;
	  });

export type UReceiverStoreEntry = {
	readonly leafId: string;
	readonly side: UReceiverSide;
	readonly support: UReceiverSupport;
	readonly coverage: UReceiverCoverageState;
	readonly response: ResponseDescriptor;
	readonly events: readonly UReceiverIncidentEvent[];
};

export type UReceiverStore = {
	readonly contract: typeof U_RECEIVER_STORE_CONTRACT;
	readonly identity: UReceiverStoreIdentity;
	/** Leaves held as explicit events. */
	readonly entries: readonly UReceiverStoreEntry[];
	/** Leaves held as exact sufficient statistics. */
	readonly table?: UReceiverTable;
};

export type UReceiverQuery = {
	readonly contract: typeof U_RECEIVER_QUERY_CONTRACT;
	readonly point: UReceiverPoint;
	readonly expected: UReceiverIdentity;
	/** Declared response family; checked against exact event evidence. */
	readonly family: DiffuseResponseFamily;
	/** Requested source filter. An empty list is invalid. */
	readonly sourceIds: readonly string[];
	/** Local unit outgoing direction toward the eye (z > 0). */
	readonly outgoingDirection: Vec3;
};

export type UReceiverContributionTag = {
	readonly kind: 'u-receiver-contribution';
	readonly leafId: string;
	readonly sourceId: string;
	readonly family: DiffuseResponseFamily;
	readonly responseClass: 'U';
	readonly query: ResponseSpanQuery;
	readonly descriptorKey: string;
	readonly side: UReceiverSide;
	readonly coverage: UReceiverCoverageState;
	readonly eventIds: readonly string[];
	readonly sampledZero: boolean;
};

export type UReceiverQueryContribution = {
	readonly sourceId: string;
	readonly rgb: Rgb;
	readonly incidentPower: number;
	readonly tag: UReceiverContributionTag;
};

export type UReceiverQuerySuccess = {
	readonly ok: true;
	readonly status: 'measured' | 'sampled-zero';
	readonly sampledZero: boolean;
	readonly rgb: Rgb;
	readonly incidentPower: number;
	readonly contributions: readonly UReceiverQueryContribution[];
	readonly leafId: string;
	readonly point: UReceiverPoint;
	readonly family: DiffuseResponseFamily;
	readonly coverage: UReceiverCoverageState;
	readonly labels: readonly string[];
};

export type UReceiverQueryFailure = {
	readonly ok: false;
	readonly status: 'invalid' | 'unavailable' | 'withheld';
	readonly reason: string;
	readonly message: string;
};

export type UReceiverQueryResult = UReceiverQuerySuccess | UReceiverQueryFailure;
