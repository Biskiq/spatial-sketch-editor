/** WS8 · the probes of a view (`wgsl/probes.ts`) as the pixels that the tile owns. */
import {
	createOwnershipCollector,
	ordinaryOwned,
	type OwnershipProbe,
} from '../transport/ownership';
import type { SurfaceShading } from '../optics/types';
import type { PackedEntry } from './scene-pack';
import { PROBE, PROBE_ROWS } from './wgsl/probes';

/** What a point shows, in bits: a surface, one that is always owned, one that has caustic light. */
const SURFACE = 1;
const ORDINARY = 2;
const CAUSTIC = 4;

export function probesReader(
	entries: readonly PackedEntry[],
	shading: ReadonlyMap<string, SurfaceShading>,
	capped: boolean,
	g4: boolean,
) {
	const collector = createOwnershipCollector(capped, shading, g4);
	const surfaces = entries.map(({ path, material }) => {
		const materialId = material.drawableId ?? material.id;
		const opaque = material.surface.kind === 'opaque';
		return {
			surfaceId: `${path}|${materialId}`,
			materialId,
			opaque,
			kind: SURFACE | (ordinaryOwned(shading, materialId, opaque) ? ORDINARY : 0),
		};
	});
	/** The probe in the middle comes first, and only a tile coarser than its view counts it. */
	const from = capped ? 0 : 1;
	let uncertain = false;
	return {
		/** Whether the GPU could not say what some pixel looks at. */
		uncertain: () => uncertain,
		add(first: number, count: number, rows: Float32Array): void {
			for (let i = 0; i < count; i++) {
				const at = 4 * PROBE_ROWS * i;
				let all = SURFACE | ORDINARY | CAUSTIC;
				let any = 0;
				for (let k = 0; k < PROBE_ROWS; k++) {
					const o = at + 4 * k;
					uncertain ||= rows[o] !== PROBE.nothing && rows[o] !== PROBE.surface;
					if (k < from) continue;
					const kind =
						rows[o] === PROBE.surface
							? surfaces[rows[o + 1]!]!.kind | (rows[o + 2] ? CAUSTIC : 0)
							: 0;
					all &= kind;
					any |= kind;
				}
				// Nearly every pixel is owned at all its points, or at none.
				if (!(any & (ORDINARY | CAUSTIC))) continue;
				if (all & ORDINARY || (all & CAUSTIC && !(any & ORDINARY))) {
					collector.addWhole(first + i, !(any & ORDINARY));
					continue;
				}
				const probe = (k: number): OwnershipProbe => {
					const o = at + 4 * k;
					if (rows[o] === PROBE.nothing) return { status: 'nothing' };
					const { surfaceId, materialId, opaque } = surfaces[rows[o + 1]!]!;
					return {
						status: 'surface',
						surfaceId,
						materialId,
						opaque,
						distance: rows[o + 3]!,
						caustic: rows[o + 2] !== 0,
					};
				};
				const probes = Array.from({ length: PROBE_ROWS - from }, (_, k) => probe(k + from));
				collector.add(first + i, probes, () => probe(0));
			}
		},
		block: collector.block,
	};
}
