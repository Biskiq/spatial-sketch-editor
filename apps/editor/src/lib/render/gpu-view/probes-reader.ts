/** WS8 · the probes of a view (`wgsl/probes.ts`) as the pixels that the tile owns. */
import {
	createOwnershipCollector,
	ordinaryOwned,
	type OwnershipProbe,
} from '../transport/ownership';
import type { SurfaceShading } from '../optics/types';
import type { PackedEntry } from './scene-pack';
import { KIND, MIXED_WORDS, PIXEL, type PixelClasses } from './probe-classes';
import { PROBE, PROBE_ROWS } from './wgsl/probes';

/** What a point shows, in bits: a surface, one that is always owned, one that has caustic light. */
const { surface: SURFACE, ordinary: ORDINARY, caustic: CAUSTIC } = KIND;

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
	/** A pixel that is owned at some of its points: its rows, as the kernel left them. */
	const addMixed = (pixel: number, rows: Float32Array, at: number) => {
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
		collector.add(pixel, probes, () => probe(0));
	};
	return {
		/** What `probe-classes.ts` has to know to sort the pixels itself. */
		kinds: Uint32Array.from(surfaces, ({ kind }) => kind),
		from,
		/** Takes pixels that were sorted on the GPU, all of a view. */
		addSorted(total: number, { of, mixed }: PixelClasses): void {
			for (let pixel = 0, row = 0; pixel < total; pixel++) {
				const what = of(pixel);
				if (what === PIXEL.none) continue;
				if (what !== PIXEL.mixed) collector.addWhole(pixel, what === PIXEL.caustic);
				else addMixed(pixel, mixed, MIXED_WORDS * row++ + 4);
			}
		},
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
				addMixed(first + i, rows, at);
			}
		},
		block: collector.block,
	};
}
