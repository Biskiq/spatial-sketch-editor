/**
 * Inspection reflections: the analytic P5 field and LF3's transferred local cube.
 *
 * An inspection owns another renderer generation, so it cannot sample the
 * Stage's GPU texture. It receives the six completed scene-linear faces, builds
 * its own PMREM once per accepted cube, and binds the result to the metal swatch.
 * The swatch is not a World receiver at the captured anchor, so the cube's
 * placement only identifies which accepted capture was transferred; the sample
 * carries the room's prefiltered radiance rather than a second parallax
 * projection. The in-place Stage comparison carries the full placement.
 */
import {
	CubeReflectionMapping,
	CubeTexture,
	DataTexture,
	HalfFloatType,
	LinearSRGBColorSpace,
	RGBAFormat,
	type Texture,
} from 'three';
import { PMREMGenerator, type WebGPURenderer } from 'three/webgpu';
import { activeLocalReflectionTransfer } from '../resources/local-reflection-transfer';
import {
	createReflectionStore,
	type ReflectionBinding,
	type ReflectionFaces,
} from '../resources/reflection-store';
import type { InspectionRenderer } from './inspection';
import type { WorldLightSample } from './inspection-world';
import { worldReflectionRequest } from './world-reflection-pmrem';

let localBindingSerial = 0;

function toHalf(value: number): number {
	// Three's target format is half float; a float32 face is not guaranteed to be
	// filterable on every WebGPU adapter, and the PMREM conversion samples it.
	const clamped = Math.max(-65_504, Math.min(65_504, value));
	const asFloat = new Float32Array([clamped]);
	const bits = new Uint32Array(asFloat.buffer)[0]!;
	const sign = (bits >>> 16) & 0x8000;
	const exponent = ((bits >>> 23) & 0xff) - 127 + 15;
	const fraction = bits & 0x7fffff;
	if (exponent <= 0) {
		if (exponent < -10) return sign;
		return sign | ((fraction | 0x800000) >>> (1 - exponent + 13));
	}
	if (exponent >= 0x1f) return sign | 0x7c00;
	// Round-to-nearest, ties away from zero, as the hardware converter does.
	return sign | (exponent << 10) | ((fraction + 0x1000) >>> 13);
}

/** Reflect one packed RGBA face horizontally, row by row. */
function flipFaceX(data: Float32Array, size: number): Float32Array {
	const flipped = new Float32Array(data.length);
	const row = size * 4;
	for (let y = 0; y < size; y += 1) {
		for (let x = 0; x < size; x += 1) {
			const from = y * row + x * 4;
			const to = y * row + (size - 1 - x) * 4;
			flipped[to] = data[from]!;
			flipped[to + 1] = data[from + 1]!;
			flipped[to + 2] = data[from + 2]!;
			flipped[to + 3] = data[from + 3]!;
		}
	}
	return flipped;
}

function cubeTextureFromFaces(faces: ReflectionFaces): CubeTexture {
	const images = faces.faces.map((data, face) => {
		// PMREM's cube-UV convention reads the two X faces as horizontal
		// mirrors of the capture camera. The Stage applies that reflection
		// before filtering; the transferred copy must do the same or This World
		// would not carry the Stage's accepted radiance.
		const source = face < 2 ? flipFaceX(data, faces.size) : data;
		const half = new Uint16Array(source.length);
		for (let index = 0; index < source.length; index += 1) half[index] = toHalf(source[index]!);
		const texture = new DataTexture(half, faces.size, faces.size, RGBAFormat, HalfFloatType);
		texture.colorSpace = LinearSRGBColorSpace;
		texture.needsUpdate = true;
		return texture;
	});
	const texture = new CubeTexture(images);
	texture.mapping = CubeReflectionMapping;
	texture.colorSpace = LinearSRGBColorSpace;
	// The faces are already in the uploaded order the capture wrote; a plain
	// CubeTexture would flip Y and swap the two horizontal face layers.
	texture.flipY = false;
	texture.needsUpdate = true;
	return texture;
}

/** Build one PMREM from the transferred faces; the caller owns the target. */
function localPmrem(renderer: WebGPURenderer, faces: ReflectionFaces) {
	const texture = cubeTextureFromFaces(faces);
	const generator = new PMREMGenerator(renderer);
	try {
		return generator.fromCubemap(texture);
	} finally {
		generator.dispose();
		for (const image of texture.image as DataTexture[]) image.dispose();
		texture.dispose();
	}
}

export function createInspectionReflections(renderer: InspectionRenderer) {
	const store = createReflectionStore();
	const handles = { interior: store.createHandle(), exterior: store.createHandle() };
	const local = new Map<
		string,
		{ readonly binding: ReflectionBinding; readonly texture: Texture; readonly dispose: () => void }
	>();
	let cachedLocalKey: string | null = null;
	const stats = {
		requests: 0,
		localRequests: 0,
		localHits: 0,
		localBuilds: 0,
		localMisses: 0,
		localEvictions: 0,
		analyticRequests: 0,
		cached: 0,
		lastKind: null as 'local' | 'analytic' | null,
		lastKey: null as string | null,
		buildMs: 0,
	};
	if (import.meta.env.DEV) {
		(
			globalThis as typeof globalThis & {
				__biskiqInspectionReflection?: () => typeof stats;
			}
		).__biskiqInspectionReflection = () => ({ ...stats, cached: local.size });
	}

	return {
		async bindingFor({
			selection,
			source,
			acceptedSkyKey,
			localKey: requestedLocalKey,
		}: NonNullable<WorldLightSample['reflection']>) {
			if (!('isWebGPURenderer' in renderer)) return null;
			// DEV isolation: prove which field the swatch carries by dropping the
			// transfer; the analytic selection remains.
			const localKey =
				(globalThis as typeof globalThis & { __biskiqInspectionIgnoreLocal?: boolean })
					.__biskiqInspectionIgnoreLocal === true
					? null
					: requestedLocalKey;
			stats.requests += 1;
			// A transferred capture wins over the analytic field for the same
			// subject; the Stage activated it only for the qualifying Room.
			if (localKey !== null && localKey !== undefined) {
				// The inspection keeps one accepted cube. A new subject or content
				// identity releases the previous PMREM instead of growing a cache for
				// the life of the generation.
				if (cachedLocalKey !== null && cachedLocalKey !== localKey) {
					for (const entry of local.values()) entry.dispose();
					stats.localEvictions += local.size;
					local.clear();
				}
				cachedLocalKey = localKey;
				stats.localRequests += 1;
				stats.lastKey = localKey;
				const cached = local.get(localKey);
				if (cached !== undefined) {
					stats.localHits += 1;
					stats.lastKind = 'local';
					return cached.binding;
				}
				const transfer = activeLocalReflectionTransfer();
				if (transfer !== null && transfer.key === localKey) {
					const faces = await transfer.faces();
					if (faces !== null) {
						const started = performance.now();
						const target = localPmrem(renderer as WebGPURenderer, faces);
						stats.buildMs += performance.now() - started;
						stats.localBuilds += 1;
						stats.lastKind = 'local';
						const binding: ReflectionBinding = {
							id: ++localBindingSerial,
							// The transferred faces are a complete local cube, not P5's
							// analytic field: the swatch samples it with local weight and
							// local dielectric admission.
							kind: 'local',
							subscribe(update) {
								update({ texture: target.texture });
								return () => {};
							},
						};
						local.set(localKey, {
							binding,
							texture: target.texture,
							dispose: () => target.dispose(),
						});
						return binding;
					}
				}
				stats.localMisses += 1;
			}
			if (selection === null || source === null) return null;
			stats.analyticRequests += 1;
			stats.lastKind = 'analytic';
			const handle = handles[selection];
			const release = handle.binding.subscribe(() => {});
			handle.request(
				worldReflectionRequest(renderer as WebGPURenderer, source, acceptedSkyKey ?? undefined),
			);
			try {
				await store.settled();
			} finally {
				release();
			}
			return handle.binding;
		},
		dispose() {
			for (const entry of local.values()) entry.dispose();
			local.clear();
			cachedLocalKey = null;
			store.dispose();
		},
	};
}
