/**
 * Diffuse sky irradiance and the deterministic hemisphere quadrature.
 *
 * Split from `radiance.ts` so each file stays within the repository's locality
 * budget. The field, ground bounce and single-scattering limits are the same
 * ones documented there; this module consumes the disc-free product, it does
 * not add another optical authority.
 */
import { horizonCosine } from './geometry';
import { addRgb, assertPositiveInteger, dot, expRgb, normalize } from './math';
import { atmosphereProfileKey, resolveGroundAlbedo } from './profiles';
import { directNormalIlluminance } from './photometry';
import { discFreeRadiance, sourceKey, validateTable, type SkyRadianceMap } from './radiance';
import { atmospherePath, type TransmittanceTable } from './transmittance';
import type {
	AtmosphereObserver,
	AtmosphereProfile,
	AtmosphereSource,
	Rgb,
	Vec3,
} from './types';

const TWO_PI = Math.PI * 2;

export type HemisphereSample = {
	readonly direction: Vec3;
	readonly weight: number;
};

/**
 * Deterministic uniform-solid-angle hemisphere quadrature around `normal`.
 * `weight` is the solid-angle measure; for constant radiance `L`,
 * `Σ L max(n·ω,0) weight` is exactly `πL`.
 */
export function hemisphereQuadrature(
	normal: Vec3,
	azimuthSamples: number,
	polarSamples: number,
): HemisphereSample[] {
	assertPositiveInteger(azimuthSamples, 'azimuthSamples');
	assertPositiveInteger(polarSamples, 'polarSamples');
	if (azimuthSamples > 4096 || polarSamples > 4096) {
		throw new RangeError('hemisphere sample counts must each be at most 4096');
	}
	if (azimuthSamples * polarSamples > 1_000_000) {
		throw new RangeError('hemisphere sample grid must contain at most 1,000,000 samples');
	}
	const n = normalize(normal);
	const helper: Vec3 = Math.abs(n[1]) < 0.999 ? [0, 1, 0] : [1, 0, 0];
	const tangent = normalize([
		helper[1] * n[2] - helper[2] * n[1],
		helper[2] * n[0] - helper[0] * n[2],
		helper[0] * n[1] - helper[1] * n[0],
	]);
	const bitangent: Vec3 = [
		n[1] * tangent[2] - n[2] * tangent[1],
		n[2] * tangent[0] - n[0] * tangent[2],
		n[0] * tangent[1] - n[1] * tangent[0],
	];
	const weight = TWO_PI / (azimuthSamples * polarSamples);
	const samples: HemisphereSample[] = [];
	for (let p = 0; p < polarSamples; p += 1) {
		const z = (p + 0.5) / polarSamples;
		const radial = Math.sqrt(Math.max(0, 1 - z * z));
		for (let a = 0; a < azimuthSamples; a += 1) {
			const phi = ((a + 0.5) / azimuthSamples) * TWO_PI;
			const x = radial * Math.cos(phi);
			const y = radial * Math.sin(phi);
			samples.push({
				direction: [
					tangent[0] * x + bitangent[0] * y + n[0] * z,
					tangent[1] * x + bitangent[1] * y + n[1] * z,
					tangent[2] * x + bitangent[2] * y + n[2] * z,
				],
				weight,
			});
		}
	}
	return samples;
}

export type DiffuseSkyIrradianceOptions = {
	readonly azimuthSamples?: number;
	readonly polarSamples?: number;
	readonly viewSteps?: number;
	readonly transmittanceTable?: TransmittanceTable;
	/** A complete sky product; its view steps, gain and tint are already baked. */
	readonly radianceMap?: SkyRadianceMap;
	readonly groundAlbedo?: Rgb;
	readonly includeGround?: boolean;
	readonly skyGain?: number;
	readonly skyTint?: Rgb;
};

export type DiffuseSkyIrradiance = {
	/** Total diffuse irradiance on the receiver, lux in Rec.709 luminance. */
	readonly irradiance: Rgb;
	/** Disc-free atmosphere and airlight contribution, before the ground bounce. */
	readonly atmosphere: Rgb;
	/** Local Lambertian ground-reflected contribution. */
	readonly ground: Rgb;
	/**
	 * Local ground radiance in cd/m². Zero when the ground is excluded or the
	 * receiver hemisphere cannot see it (for example, a horizontal up receiver).
	 */
	readonly groundRadiance: Rgb;
	readonly sampleCount: number;
	readonly groundSampleCount: number;
	readonly groundAlbedo: Rgb;
};

function validateRadianceMap(
	profile: AtmosphereProfile,
	observer: AtmosphereObserver,
	up: Vec3,
	sources: readonly AtmosphereSource[],
	map: SkyRadianceMap | undefined,
): void {
	if (!map) return;
	if (map.profileKey !== atmosphereProfileKey(profile)) {
		throw new Error('sky radiance map does not match the atmosphere profile');
	}
	if (Math.abs(map.observerHeightMeters - observer.heightMeters) > 1e-6) {
		throw new Error('sky radiance map was built for a different observer height');
	}
	if (dot(map.frame.up, up) < 1 - 1e-9) {
		throw new Error('sky radiance map was built for a different observer up');
	}
	if (map.sourcesKey !== sourceKey(sources)) {
		throw new Error('sky radiance map was built for different celestial sources');
	}
}

function radianceAt(
	profile: AtmosphereProfile,
	observer: AtmosphereObserver,
	direction: Vec3,
	sources: readonly AtmosphereSource[],
	options: DiffuseSkyIrradianceOptions,
	map: SkyRadianceMap | undefined,
): Rgb {
	if (map) return map.sample(direction);
	return discFreeRadiance(profile, observer, direction, sources, {
		viewSteps: options.viewSteps,
		transmittanceTable: options.transmittanceTable,
		skyGain: options.skyGain,
		skyTint: options.skyTint,
	});
}

/**
 * Diffuse irradiance on a receiver with an optional local ground bounce.
 *
 * The ground term is the first-order Lambertian response to direct bodies plus
 * the disc-free sky on a horizontal surface at the same observer height. It is
 * not a converged interreflection solve. A horizontal up-facing receiver does
 * not see the ground and receives only `atmosphere`.
 */
export function diffuseSkyIrradiance(
	profile: AtmosphereProfile,
	observer: AtmosphereObserver,
	normal: Vec3,
	sources: readonly AtmosphereSource[],
	options: DiffuseSkyIrradianceOptions = {},
): DiffuseSkyIrradiance {
	const up = normalize(observer.up ?? [0, 1, 0]);
	const n = normalize(normal);
	const azimuthSamples = options.azimuthSamples ?? 64;
	const polarSamples = options.polarSamples ?? 32;
	const includeGround = options.includeGround ?? true;
	const albedo = resolveGroundAlbedo(profile, options.groundAlbedo);
	validateTable(profile, options.transmittanceTable);
	for (const source of sources) {
		normalize(source.direction);
		if (!source.aboveAtmosphereNormalIlluminance.every((c) => Number.isFinite(c) && c >= 0)) {
			throw new RangeError('source illuminance must be finite and non-negative');
		}
	}
	validateRadianceMap(profile, observer, up, sources, options.radianceMap);
	const observerAtHeight = { heightMeters: observer.heightMeters, up };

	let groundRadiance: Rgb = [0, 0, 0];
	let groundSampleCount = 0;
	const receiverCanSeeGround = dot(n, up) < 1 - 1e-12;
	if (includeGround && receiverCanSeeGround && (albedo[0] > 0 || albedo[1] > 0 || albedo[2] > 0)) {
		const groundSamples = hemisphereQuadrature(up, azimuthSamples, polarSamples);
		let directR = 0;
		let directG = 0;
		let directB = 0;
		for (const source of sources) {
			const direction = normalize(source.direction);
			const cosine = Math.max(0, dot(direction, up));
			if (cosine === 0) continue;
			const direct = directNormalIlluminance(profile, observerAtHeight, source);
			directR += direct[0] * cosine;
			directG += direct[1] * cosine;
			directB += direct[2] * cosine;
		}

		let skyR = 0;
		let skyG = 0;
		let skyB = 0;
		for (const sample of groundSamples) {
			const cosine = Math.max(0, dot(sample.direction, up));
			if (cosine === 0) continue;
			const radiance = radianceAt(
				profile,
				observerAtHeight,
				sample.direction,
				sources,
				options,
				options.radianceMap,
			);
			skyR += radiance[0] * cosine * sample.weight;
			skyG += radiance[1] * cosine * sample.weight;
			skyB += radiance[2] * cosine * sample.weight;
		}
		groundRadiance = [
			(albedo[0] / Math.PI) * (directR + skyR),
			(albedo[1] / Math.PI) * (directG + skyG),
			(albedo[2] / Math.PI) * (directB + skyB),
		];
		groundSampleCount = groundSamples.length;
	}

	const receiverSamples = hemisphereQuadrature(n, azimuthSamples, polarSamples);
	let atmosphereR = 0;
	let atmosphereG = 0;
	let atmosphereB = 0;
	let groundR = 0;
	let groundG = 0;
	let groundB = 0;
	const groundHasEnergy = groundRadiance[0] > 0 || groundRadiance[1] > 0 || groundRadiance[2] > 0;
	for (const sample of receiverSamples) {
		const cosine = Math.max(0, dot(n, sample.direction));
		if (cosine === 0) continue;
		const radiance = radianceAt(
			profile,
			observerAtHeight,
			sample.direction,
			sources,
			options,
			options.radianceMap,
		);
		atmosphereR += radiance[0] * cosine * sample.weight;
		atmosphereG += radiance[1] * cosine * sample.weight;
		atmosphereB += radiance[2] * cosine * sample.weight;
		if (includeGround && groundHasEnergy) {
			const muUp = dot(sample.direction, up);
			if (muUp <= horizonCosine(profile, observer.heightMeters)) {
				const path = atmospherePath(profile, observer.heightMeters, muUp);
				if (path.groundHit) {
					const transmittance = expRgb(path.opticalDepth);
					const weight = cosine * sample.weight;
					groundR += transmittance[0] * groundRadiance[0] * weight;
					groundG += transmittance[1] * groundRadiance[1] * weight;
					groundB += transmittance[2] * groundRadiance[2] * weight;
				}
			}
		}
	}

	const atmosphere: Rgb = [atmosphereR, atmosphereG, atmosphereB];
	const ground: Rgb = [groundR, groundG, groundB];
	return {
		irradiance: addRgb(atmosphere, ground),
		atmosphere,
		ground,
		groundRadiance,
		sampleCount: receiverSamples.length,
		groundSampleCount,
		groundAlbedo: albedo,
	};
}
