/**
 * G4 Stage 6b WS8 · gathered daylight where the eye sees it.
 *
 * The receivers gather daylight behind frosted panes as one mean per cell. That is enough for the
 * bounces that follow, but on screen a sun patch with its edge inside a cell becomes a staircase.
 * The sampler works from any point, so eye paths run it for the sun at the very points they see.
 * All other light still comes from the cells, and the cell means of what is sampled anew are taken
 * out there, so that every path of light counts once.
 */
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import type { OpticalHit, SurfaceShading } from '../optics/types';
import type { OpticalScene } from '../optics/scene';
import { toLocal } from '../transport/context';
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM } from '../transport/spectrum';
import { drainSteps } from '../optics/cooperative';
import { matteRadiance, matteResponseOf } from './matte-response';
import { lateOf, rowLookup } from './packed-views';
import {
	gatherAtPoint,
	gatherSheetsSteps,
	newGatherWork,
	type GatherDeposit,
	type DistantSource,
	type GatherSheets,
	type ReceiverGatherContext,
} from './receiver-gather';
import type { ReconstructedReceiverField } from './receiver-reconstruction';
import type { Dir } from './response-eval';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from './spectral-contract';
import { SPECTRAL_BUNDLE_LANES, SpectralLanes } from './wavelength-lanes';

/** The part of a field that eye paths sample themselves: its share of the cells, and what is needed to sample it anew. */
export type FieldDaylight = {
	readonly sources: readonly {
		readonly source: DistantSource;
		/** Reconstructed base irradiance that is part of the field's own, three values per cell. */
		readonly irradiance: Float64Array;
		/** Mean radiance along the normal that this light has a cell show, three values per cell. */
		readonly shown: Float64Array;
	}[];
} & DaylightAir;

/** What the light crosses on its way: fog, area lights and the shadow of clouds. */
export type DaylightAir = Pick<ReceiverGatherContext, 'fog' | 'weather' | 'rectEmitters'>;

/** Sum over the sources, under the gains of the field. */
function total(field: ReconstructedReceiverField, part: 'irradiance' | 'shown'): Float64Array {
	const sum = new Float64Array(field.cellIds.length * 3);
	for (const entry of field.daylight?.sources ?? []) {
		const gain = field.sources[entry.source.sourceId]?.gainFactor ?? 1;
		for (let k = 0; k < sum.length; k++) sum[k]! += gain * entry[part][k]!;
	}
	return sum;
}

/** Where a page has the two parts: `PAGE` of the kernels. */
const IN_PAGE = { irradiance: 3, shown: 46 } as const;

/** The values are added up when the first cell is read. While they are on the GPU, cells are asked for one by one. */
const readerOf = (field: ReconstructedReceiverField, part: keyof typeof IN_PAGE) => {
	const rowOf = rowLookup(field.cellIds);
	const late = lateOf(field.daylight!.sources[0]);
	let values: Float64Array | null = null;
	return (cellId: string): Rgb | null => {
		if (late && !late.filled) {
			const row = rowOf(cellId);
			if (row < 0) return null;
			const cell = late.cell(row);
			const sum: [number, number, number] = [0, 0, 0];
			for (const { source } of field.daylight!.sources) {
				const gain = field.sources[source.sourceId]?.gainFactor ?? 1;
				for (let c = 0; c < 3; c++)
					sum[c]! += gain * cell.get(source.sourceId)![IN_PAGE[part] + c]!;
			}
			return sum;
		}
		values ??= total(field, part);
		const at = rowOf(cellId) * 3;
		return at < 0 ? null : [values[at]!, values[at + 1]!, values[at + 2]!];
	};
};

/** Gathered irradiance held in a cell of the field, or `null` when the field has none. */
export function daylightIrradiance(
	field: ReconstructedReceiverField,
): ((cellId: string) => Rgb | null) | null {
	return field.daylight ? readerOf(field, 'irradiance') : null;
}

export type SeenPoint = {
	readonly hit: OpticalHit;
	/** Geometric normal of the seen side. */
	readonly side: Vec3;
	/** Shading frame, and the direction towards the eye in it. */
	readonly frame: readonly [Vec3, Vec3, Vec3];
	readonly wo: Dir;
	readonly shading: SurfaceShading;
	/** The wavelength of the path, when it carries only one. */
	readonly lambda: number | null;
};

export type SeenDaylight = { readonly sourceId: string; readonly radiance: Rgb };

/** Gathered daylight that a point sends to the eye, by source. A wavelength's is projected to RGB. */
export type DaylightReader = {
	at(point: SeenPoint, random: () => number): readonly SeenDaylight[];
};

/** The sheets of a scene as it was last read; an install changes them under the same scene. */
const SHEETS = new WeakMap<
	OpticalScene,
	{ readonly epoch: string; readonly sheets: GatherSheets }
>();

function sheetsOf(scene: OpticalScene): GatherSheets {
	const epoch = JSON.stringify(scene.epoch());
	const known = SHEETS.get(scene);
	if (known?.epoch === epoch) return known.sheets;
	const sheets = drainSteps(gatherSheetsSteps(scene));
	SHEETS.set(scene, { epoch, sheets });
	return sheets;
}

/** Fresh samples at each point. */
export function createDaylightSampler(
	field: ReconstructedReceiverField,
	scene: OpticalScene,
): DaylightReader | null {
	const { daylight } = field;
	if (!daylight) return null;
	const sheets = sheetsOf(scene);
	const ctx = {
		scene,
		...(daylight.fog ? { fog: daylight.fog } : {}),
		...(daylight.weather ? { weather: daylight.weather } : {}),
		...(daylight.rectEmitters ? { rectEmitters: daylight.rectEmitters } : {}),
	};
	const sources = daylight.sources.map(({ source }) => ({
		source,
		gain: field.sources[source.sourceId]?.gainFactor ?? 1,
	}));
	const work = newGatherWork();
	return {
		at({ hit, side, frame, wo, shading, lambda }, random) {
			const response = matteResponseOf(shading);
			if (!response) return [];
			const point = {
				position: hit.position as Vec3,
				normal: side,
				positionError: hit.positionError,
			};
			const hero = random();
			const lanes = () =>
				lambda === null
					? new SpectralLanes(SPECTRAL_BUNDLE_LANES, hero)
					: new SpectralLanes(1, (lambda - LAMBDA_MIN_NM) / (LAMBDA_MAX_NM - LAMBDA_MIN_NM));
			const seen: SeenDaylight[] = [];
			for (const { source, gain } of sources) {
				if (!(gain > 0)) continue;
				const radiance: Rgb = [0, 0, 0];
				const deposit: GatherDeposit = (light, direction) => {
					const wi = toLocal(direction, ...frame);
					if (!(wi[2] > 0)) return;
					const payload = light.payload(DEFAULT_SPECTRAL_BASIS.basisId, SPECTRAL_MEASURE_TAG);
					const shown = matteRadiance(response, payload, wi, wo);
					for (let c = 0; c < 3; c++) radiance[c]! += gain * shown[c]!;
				};
				gatherAtPoint(ctx, sheets, source, point, lanes, random, work, deposit);
				if (radiance[0] !== 0 || radiance[1] !== 0 || radiance[2] !== 0)
					seen.push({ sourceId: source.sourceId, radiance });
			}
			return seen;
		},
	};
}

/** Mean radiance along the normal that gathered daylight has a cell show, or `null` without any. */
export const daylightShown = (
	field: ReconstructedReceiverField,
): ((cellId: string) => Rgb | null) | null => (field.daylight ? readerOf(field, 'shown') : null);

/** The mean over the cell that was hit, seen along its normal. */
export function createDaylightMeans(
	field: ReconstructedReceiverField,
	cellOf: (hit: OpticalHit) => string | null,
): DaylightReader | null {
	const read = daylightShown(field);
	if (!read) return null;
	return {
		at({ hit }) {
			const cell = cellOf(hit);
			const radiance = cell === null ? null : read(cell);
			return radiance ? [{ sourceId: 'gathered-daylight', radiance }] : [];
		},
	};
}
