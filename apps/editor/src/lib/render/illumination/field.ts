/**
 * X1 · the shared, read-only illumination interface.
 *
 * Presentation is a reading of the accepted World's illumination. It never
 * owns a light model, never evaluates an authored light entity, and never
 * writes back into transport. The optical owners publish their actual
 * scene-linear terms through this contract; presentation consumes a snapshot
 * of them and applies at most the one tagged artistic grouping.
 *
 * Every term is an irradiance (linear RGB, scene-linear). `sky` is unreflected
 * environment radiance, `direct` is direct illumination from every emitter
 * family (spot, point, area, distant) including the settled shadow and medium
 * response, `firstDiffuse` is the first diffuse reflection, `higherDiffuse`
 * is every further diffuse reflection, and `named` carries subsequent optical
 * products (for example caustics) each once. Emitter families are never
 * transport orders.
 */
import type { Vec3 } from '../atmosphere/types';

export type LinearRgb = [number, number, number];

export type IlluminationTerms = {
	readonly sky: LinearRgb;
	readonly direct: LinearRgb;
	readonly firstDiffuse: LinearRgb;
	readonly higherDiffuse: LinearRgb;
	/** Future named optical terms, each once, never repeating a physical term. */
	readonly named: Readonly<Record<string, LinearRgb>>;
};

/**
 * A read-only, scene-linear illumination field.
 *
 * `key` is the stable optical input identity: it depends on geometry, materials,
 * accepted sky and sources, and never on a presentation recipe or seed. `key`
 * stays equal across successive publications of the same optical inputs (for
 * example a coarse then a fine D1 level). `generation` names the publication
 * itself inside its producer scope and changes on every publication, so
 * consumers never reuse results from an earlier product with the same inputs.
 */
export type IlluminationField = {
	readonly key: string;
	readonly generation: number;
	/** The producer and qualification state, for evidence and diagnostics. */
	readonly source: string;
	readonly qualified: boolean;
	sample(position: Vec3, normal: Vec3): IlluminationTerms;
};

/** The full identity of a published field: stable inputs plus publication. */
export function illuminationFieldIdentity(field: IlluminationField): string {
	return `${field.key}#${field.generation}`;
}

export const ZERO_RGB: LinearRgb = Object.freeze([0, 0, 0]) as LinearRgb;

export function zeroTerms(): IlluminationTerms {
	return {
		sky: [0, 0, 0],
		direct: [0, 0, 0],
		firstDiffuse: [0, 0, 0],
		higherDiffuse: [0, 0, 0],
		named: {},
	};
}

export function illuminationLuminance(rgb: readonly [number, number, number]): number {
	return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
