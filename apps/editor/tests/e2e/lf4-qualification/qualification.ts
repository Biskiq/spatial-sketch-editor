/**
 * LF4 browser qualification on the product WorldEnvironment.
 *
 * One fixed camera sees the arch, its shadow stick and a horizontal 18% grey
 * card. For each accepted geographic source the page updates the real
 * `WorldEnvironment`, renders through the observed WebGPU/WebGL2 renderer into a
 * scene-linear float target, and reads the product's pixels. Expected values
 * come from the same evaluator the renderer consumes; the independent JPL and
 * photometry checks live in the unit suites.
 */
import {
	DirectionalLight,
	FloatType,
	LinearSRGBColorSpace,
	Mesh,
	MeshLambertMaterial,
	NoToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	PointLight,
	RGBAFormat,
	RenderTarget,
	Scene,
	Vector3,
} from 'three';
import { tick } from 'svelte';
import type { WebGPURenderer } from 'three/webgpu';
import {
	SCENE_GEOGRAPHIC_NATURAL_ATMOSPHERE,
	geographicSkyFrom,
	type SceneGeographicSky,
} from '@portfolio/project-model/units';
import { rec709Luminance } from '$lib/render/atmosphere';
import {
	attachGeographicPresentation,
	cachedGeographicOpticalProduct,
	getGeographicProducerStats,
	onGeographicProductInstalled,
} from '$lib/render/geographic-environment';
import type { RendererBackend } from '$lib/render/renderer-backend';

type Case = { readonly id: string; readonly utcSeconds: number; readonly label: string };
type Pixel = [number, number, number];
type Sample = { readonly mean: Pixel; readonly max: Pixel };

const SITE = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 } as const;
const BASE = 1742472000; // 2025-03-20T12:00:00Z
const HOLD = { mode: 'held', baselineEV: 0 } as const;
const CASES: readonly Case[] = [
	{ id: 'morning', utcSeconds: BASE + 1.5 * 3600, label: '09:30 EDT' },
	{ id: 'noon', utcSeconds: BASE + 4.333 * 3600, label: '12:20 EDT' },
	{ id: 'dusk', utcSeconds: BASE + 11.333 * 3600, label: '19:20 EDT' },
	{ id: 'minus3', utcSeconds: BASE + 11.75 * 3600, label: 'Sun −3°' },
	{ id: 'minus6', utcSeconds: BASE + 12.083 * 3600, label: 'Sun −6°' },
	{ id: 'moon', utcSeconds: BASE - 5 * 3600, label: '03:00 EDT' },
];
const DISPLAY_SCALE = 1 / 1000;

function sourceOf(utcSeconds: number): SceneGeographicSky {
	return geographicSkyFrom({
		site: SITE,
		instant: { utcSeconds: Math.round(utcSeconds), offsetMinutes: -240 },
	});
}

function meanAt(data: Float32Array, width: number, height: number, x: number, yTop: number, radius = 3, flipY = false): Sample {
	let r = 0, g = 0, b = 0, max = 0, count = 0;
	const maxPixel: Pixel = [0, 0, 0];
	for (let dy = -radius; dy <= radius; dy += 1) {
		for (let dx = -radius; dx <= radius; dx += 1) {
			const px = x + dx;
			const py = yTop + dy;
			if (px < 0 || py < 0 || px >= width || py >= height) continue;
			const row = flipY ? height - 1 - py : py;
			const index = (row * width + px) * 4;
			if (index + 2 >= data.length) continue;
			const value = [data[index]!, data[index + 1]!, data[index + 2]!] as Pixel;
			r += value[0]; g += value[1]; b += value[2];
			const luminance = rec709Luminance(value);
			if (luminance > max) { max = luminance; maxPixel[0] = value[0]; maxPixel[1] = value[1]; maxPixel[2] = value[2]; }
			count += 1;
		}
	}
	return { mean: [r / count, g / count, b / count], max: maxPixel };
}

function project(camera: PerspectiveCamera, direction: readonly [number, number, number], width: number, height: number): [number, number] {
	camera.updateMatrixWorld();
	const point = new Vector3(direction[0], direction[1], direction[2]).project(camera);
	return [Math.round((point.x * 0.5 + 0.5) * width), Math.round((-point.y * 0.5 + 0.5) * height)];
}

function projectWorld(camera: PerspectiveCamera, world: readonly [number, number, number], width: number, height: number): [number, number] {
	camera.updateMatrixWorld();
	const point = new Vector3(world[0], world[1], world[2]).project(camera);
	return [Math.round((point.x * 0.5 + 0.5) * width), Math.round((-point.y * 0.5 + 0.5) * height)];
}

function png(data: Float32Array, width: number, height: number, flipY: boolean): string {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	if (context === null) throw new Error('no 2d context');
	const out = context.createImageData(width, height);
	for (let y = 0; y < height; y += 1) {
		const row = flipY ? height - 1 - y : y;
		for (let x = 0; x < width; x += 1) {
			const source = (row * width + x) * 4;
			const target = (y * width + x) * 4;
			for (let channel = 0; channel < 3; channel += 1) {
				const linear = data[source + channel]! * DISPLAY_SCALE;
				const mapped = linear / (1 + linear);
				out.data[target + channel] = Math.round(Math.min(1, Math.max(0, mapped)) ** (1 / 2.2) * 255);
			}
			out.data[target + 3] = 255;
		}
	}
	context.putImageData(out, 0, 0);
	return canvas.toDataURL('image/png').split(',')[1]!;
}

export function createQualification(input: {
	readonly renderer: WebGPURenderer;
	readonly backend: RendererBackend;
	readonly scene: Scene;
	readonly camera: PerspectiveCamera;
	readonly setSky: (sky: SceneGeographicSky) => void;
}) {
	const { renderer, backend, scene, camera, setSky } = input;
	const width = renderer.domElement.width;
	const height = renderer.domElement.height;
	const target = new RenderTarget(width, height, {
		type: FloatType,
		format: RGBAFormat,
		colorSpace: LinearSRGBColorSpace,
		depthBuffer: true,
	});
	const flipY = backend === 'webgl2';
	let orientation: { top: Pixel; bottom: Pixel } | null = null;

	async function waitForPaint(): Promise<void> {
		await tick();
		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
	}

	async function waitForFullProduct(source: SceneGeographicSky): Promise<void> {
		if (cachedGeographicOpticalProduct(source, 'full') !== undefined) return;
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				unsubscribe();
				reject(new Error('timed out waiting for worker geographic optical product'));
			}, 15_000);
			const unsubscribe = onGeographicProductInstalled(() => {
				if (cachedGeographicOpticalProduct(source, 'full') !== undefined) {
					clearTimeout(timer);
					unsubscribe();
					resolve();
				}
			});
		});
	}

	async function read(source: SceneGeographicSky): Promise<{
		frame: { width: number; height: number; png: string };
		data: Float32Array;
	}> {
		setSky(source);
		await waitForFullProduct(source);
		await waitForPaint();
		const previousTone = renderer.toneMapping;
		renderer.toneMapping = NoToneMapping;
		renderer.setRenderTarget(target);
		renderer.render(scene, camera);
		const data = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)) as Float32Array;
		renderer.setRenderTarget(null);
		renderer.toneMapping = previousTone;
		return { frame: { width, height, png: png(data, width, height, flipY) }, data };
	}

	async function run() {
		camera.aspect = width / height;
		camera.updateProjectionMatrix();
		const started = performance.now();
		const mainThreadBuildsBefore = getGeographicProducerStats().fullBuilds;
		const frames: Record<string, string> = {};
		const cases: Record<string, unknown> = {};
		for (const entry of CASES) {
			const source = sourceOf(entry.utcSeconds);
			const { frame, data } = await read(source);
			const look = attachGeographicPresentation(cachedGeographicOpticalProduct(source, 'full')!, HOLD);
			frames[entry.id] = frame.png;

			const grey = projectWorld(camera, [0, 1.03, -2.2], width, height);
		if (orientation === null) {
			orientation = {
				top: meanAt(data, width, height, Math.floor(width / 2), 8, 4, flipY).mean,
				bottom: meanAt(data, width, height, Math.floor(width / 2), height - 9, 4, flipY).mean,
			};
		}
			const card = meanAt(data, width, height, grey[0], grey[1], 4, flipY);
			const sunPoint = project(camera, look.sun.apparentDirection, width, height);
			const sunDisc = meanAt(data, width, height, sunPoint[0], sunPoint[1], 2, flipY);
			const sunRing = meanAt(data, width, height, sunPoint[0] + 18, sunPoint[1], 3, flipY);
			let sunPeak = 0;
			let sunPeakOffset: [number, number] = [0, 0];
			for (let dy = -25; dy <= 25; dy += 1) {
				for (let dx = -25; dx <= 25; dx += 1) {
					const sample = meanAt(data, width, height, sunPoint[0] + dx, sunPoint[1] + dy, 1, flipY);
					const value = rec709Luminance(sample.mean);
					if (value > sunPeak) { sunPeak = value; sunPeakOffset = [dx, dy]; }
				}
			}
			const background = scene.background as unknown as {
				isCubeTexture?: boolean;
				images?: { data?: ArrayLike<number>; width?: number; height?: number }[];
				version?: number;
			} | null;
			const bodies = scene.getObjectByName('GeographicSkyBodies');
			const sunSprite = bodies?.children[0] as { visible?: boolean; position?: { toArray(): number[] }; scale?: { toArray(): number[] } } | undefined;
			const moonPoint = project(camera, look.moon.apparentDirection, width, height);
			const moonDisc = meanAt(data, width, height, moonPoint[0], moonPoint[1], 2, flipY);
			const moonRing = meanAt(data, width, height, moonPoint[0] + 18, moonPoint[1], 3, flipY);
			let moonPeak = 0;
			let moonPeakOffset: [number, number] = [0, 0];
			for (let dy = -25; dy <= 25; dy += 1) {
				for (let dx = -25; dx <= 25; dx += 1) {
					const sample = meanAt(data, width, height, moonPoint[0] + dx, moonPoint[1] + dy, 1, flipY);
					const value = rec709Luminance(sample.mean);
					if (value > moonPeak) { moonPeak = value; moonPeakOffset = [dx, dy]; }
				}
			}

			// Sample along the stick's geometric shadow and at a perpendicular lit
			// reference. The shadow direction is the horizontal anti-Sun direction
			// in the same effective state the light uses.
			const sunDirection = look.sun.direction;
			const horizontal = Math.hypot(sunDirection[0], sunDirection[2]);
			const shadowX = (sunDirection[0] / Math.max(1e-6, horizontal)) * 2.8;
			const shadowZ = (sunDirection[2] / Math.max(1e-6, horizontal)) * 2.8;
			const shadowPoint = projectWorld(camera, [5.5 - shadowX, 0.01, 4.5 - shadowZ], width, height);
			const litPoint = projectWorld(camera, [7.7, 0.01, 6.7], width, height);
			const shadowGround = meanAt(data, width, height, shadowPoint[0], shadowPoint[1], 2, flipY);
			const litGround = meanAt(data, width, height, litPoint[0], litPoint[1], 2, flipY);
			const sunwardPoint = projectWorld(camera, [5.5 + shadowX, 0.01, 4.5 + shadowZ], width, height);
			const sunwardGround = meanAt(data, width, height, sunwardPoint[0], sunwardPoint[1], 2, flipY);
			const west = projectWorld(camera, [3.4, 0.01, 1], width, height);
			const east = projectWorld(camera, [6.2, 0.01, 1], width, height);
			const westGround = meanAt(data, width, height, west[0], west[1], 2, flipY);
			const eastGround = meanAt(data, width, height, east[0], east[1], 2, flipY);

			const groundSamples: number[] = [];
			for (let ix = -6; ix <= 6; ix += 1) {
				for (let iz = -9; iz <= 4; iz += 1) {
					const point = projectWorld(camera, [(ix / 6) * 4, 0.01, ((iz + 2.5) / 6.5) * 4 - 1], width, height);
					groundSamples.push(rec709Luminance(meanAt(data, width, height, point[0], point[1], 1, flipY).mean));
				}
			}
			groundSamples.sort((a, b) => a - b);
			const groundMedian = groundSamples[Math.floor(groundSamples.length / 2)]!;
			const groundShadow = groundSamples[Math.floor(groundSamples.length * 0.1)]!;

			// The product must put the opening's direct patch where the effective Sun
			// says it is. Use an interior opening point and trace toward the ground;
			// the renderer is then sampled at that independently derived location.
			const down = Math.max(0.02, sunDirection[1]);
			const travel = 1.2 / down;
			const patchX = -sunDirection[0] * travel;
			const patchZ = 1 - sunDirection[2] * travel;
			const patchPoint = projectWorld(camera, [patchX, 0.01, patchZ], width, height);
			const patch = meanAt(data, width, height, patchPoint[0], patchPoint[1], 3, flipY);
			const patchLift = rec709Luminance(patch.mean) / Math.max(1e-9, groundShadow);
			const patchInView = patchPoint[0] > 8 && patchPoint[0] < width - 8 && patchPoint[1] > 8 && patchPoint[1] < height - 8;

			cases[entry.id] = {
				label: entry.label,
				utcSeconds: entry.utcSeconds,
				sun: {
					azimuthDegrees: look.sun.azimuthDegrees,
					altitudeDegrees: look.sun.altitudeDegrees,
					apparentAltitudeDegrees: look.sun.apparentAltitudeDegrees,
					directNormalLux: rec709Luminance(look.sun.directNormalIlluminance),
					horizontalLux: rec709Luminance(look.sun.horizontalIlluminance),
				},
				moon: {
					azimuthDegrees: look.moon.azimuthDegrees,
					altitudeDegrees: look.moon.altitudeDegrees,
					illuminatedFraction: look.moon.illuminatedFraction,
					directNormalLux: rec709Luminance(look.moon.directNormalIlluminance),
				},
				skyIrradianceLux: rec709Luminance(look.skyIrradiance),
				meterLux: look.meterIlluminance,
				gain: look.gain,
				card,
				expectedCardLux: rec709Luminance(look.sun.horizontalIlluminance) + rec709Luminance(look.skyIrradiance),
				sunDiscContrast: sunPeak / Math.max(1e-9, rec709Luminance(sunRing.mean)),
				sunCenterContrast: rec709Luminance(sunDisc.max) / Math.max(1e-9, rec709Luminance(sunRing.mean)),
				sunPeak: { value: sunPeak, offset: sunPeakOffset },
				camera: { far: camera.far, position: camera.position.toArray() },
				background: background === null ? null : {
					isCubeTexture: background.isCubeTexture ?? false,
					faces: background.images?.length ?? 0,
					width: background.images?.[0]?.width ?? null,
					version: background.version ?? null,
						topFaceSample: background.images?.[2]?.data
						? Array.from(background.images[2].data as ArrayLike<number>).slice(0, 8)
						: null,
				},
				zenithRadiance: look.field.sample([0, 1, 0]),
				bodies: bodies === undefined ? null : {
					position: bodies.position.toArray(),
					visible: bodies.visible,
					sunVisible: sunSprite?.visible ?? null,
					sunPosition: sunSprite?.position?.toArray() ?? null,
					sunScale: sunSprite?.scale?.toArray() ?? null,
				},
				moonDiscContrast: moonPeak / Math.max(1e-9, rec709Luminance(moonRing.mean)),
				moonCenterContrast: rec709Luminance(moonDisc.max) / Math.max(1e-9, rec709Luminance(moonRing.mean)),
				moonPeak: { value: moonPeak, offset: moonPeakOffset },
				shadow: {
					westLuminance: rec709Luminance(westGround.mean),
					eastLuminance: rec709Luminance(eastGround.mean),
					eastOverWest: rec709Luminance(eastGround.mean) / Math.max(1e-9, rec709Luminance(westGround.mean)),
					shadowLuminance: rec709Luminance(shadowGround.mean),
					litLuminance: rec709Luminance(litGround.mean),
					sunwardLuminance: rec709Luminance(sunwardGround.mean),
					litOverShadow: rec709Luminance(litGround.mean) / Math.max(1e-9, rec709Luminance(shadowGround.mean)),
					sunwardOverShadow: rec709Luminance(sunwardGround.mean) / Math.max(1e-9, rec709Luminance(shadowGround.mean)),
				},
				archPatch: {
					x: Math.abs(patchX) < 1e-6 ? 0 : patchX,
					z: patchZ,
					lift: patchLift,
					inView: patchInView,
					luminance: rec709Luminance(patch.mean),
					groundMedian,
					groundShadow,
				},
				sunPixel: sunPoint,
				moonPixel: moonPoint,
			};
		}

					// A day-to-night sequence at one held baseline must move the rendered card
			// in the same direction as the evaluated incident illuminance: up to noon,
			// then down through dusk and both twilight cases.
			const order = ['morning', 'noon', 'dusk', 'minus3', 'minus6'] as const;
			const sequence = order.map((id) => {
				const value = cases[id] as { card: Sample; expectedCardLux: number };
				return {
					id,
					card: rec709Luminance(value.card.mean),
					expected: value.expectedCardLux,
				};
			});
			const risesThenFalls = (values: readonly number[]) =>
				values[1]! > values[0]! && values[0]! > values[2]! && values[2]! > values[3]! && values[3]! > values[4]!;
			const cardMonotonic = risesThenFalls(sequence.map((value) => value.card));
			const expectedMonotonic = risesThenFalls(sequence.map((value) => value.expected));

		const noonCase = cases.noon as { sun: { azimuthDegrees: number }; archPatch: { x: number } };
		const morningCase = cases.morning as { sun: { azimuthDegrees: number }; archPatch: { x: number } };
		const duskCase = cases.dusk as { sun: { azimuthDegrees: number }; archPatch: { x: number } };
		// Sun east of south projects the opening patch west (negative x); Sun west
		// of south projects it east. The sign comes from the evaluated azimuth.
						// The direct patch lies opposite the Sun's east/west component.
				const sign = (azimuth: number) => -Math.sin((azimuth * Math.PI) / 180);
				const patchSignMatches =
					Math.sign(morningCase.archPatch.x) === Math.sign(sign(morningCase.sun.azimuthDegrees)) &&
					Math.sign(noonCase.archPatch.x) === Math.sign(sign(noonCase.sun.azimuthDegrees));
				const patchTrack = morningCase.archPatch.x < noonCase.archPatch.x;
				const morningShadow = (cases.morning as { shadow: { litOverShadow: number; sunwardOverShadow: number } }).shadow;
				// The morning anti-Sun sample is in the stick's shadow while the
				// Sun-ward and lateral samples are lit. At noon the shadow is nearly
				// under the stick and no longer discriminates direction.
				const shadowDirection =
					morningShadow.sunwardOverShadow > 2 && morningShadow.litOverShadow > 2;
				const sunDiscVisible = (cases.noon as { sunDiscContrast: number }).sunDiscContrast > 5;
				const moonDiscVisible = (cases.moon as { moonDiscContrast: number }).moonDiscContrast > 2;

		// Actual renderer photometric bridge measurement: 1 lx DirectionalLight at normal
		// incidence vs 1 cd PointLight (decay 2) at 1 m on a 0.18 Lambertian card.
		async function measurePracticalBridge() {
			const bridgeCam = new PerspectiveCamera(35, width / height, 0.1, 50);
			bridgeCam.position.set(0, 2, 0);
			bridgeCam.lookAt(0, 0, 0);
			bridgeCam.updateMatrixWorld(true);
			const cardGeo = new PlaneGeometry(2, 2);
			const cardMat = new MeshLambertMaterial({ color: 0xffffff });
			cardMat.color.setRGB(0.18, 0.18, 0.18);
			const cardMesh = new Mesh(cardGeo, cardMat);
			cardMesh.rotation.x = -Math.PI / 2;

			async function renderFloat(s: Scene): Promise<Float32Array> {
				renderer.setRenderTarget(target);
				renderer.render(s, bridgeCam);
				const pixels = (await renderer.readRenderTargetPixelsAsync(
					target,
					0,
					0,
					width,
					height,
				)) as Float32Array;
				renderer.setRenderTarget(null);
				return pixels;
			}

			const dirScene = new Scene();
			dirScene.add(cardMesh);
			const dirLight = new DirectionalLight(0xffffff, 1);
			dirLight.position.set(0, 10, 0);
			dirScene.add(dirLight);
			const dirPixels = await renderFloat(dirScene);
			const dirY = rec709Luminance(
				meanAt(dirPixels, width, height, Math.floor(width / 2), Math.floor(height / 2), 6, flipY)
					.mean,
			);

			const ptScene = new Scene();
			ptScene.add(cardMesh);
			const ptLight = new PointLight(0xffffff, 1, 0, 2);
			ptLight.position.set(0, 1, 0);
			ptScene.add(ptLight);
			const ptPixels = await renderFloat(ptScene);
			const ptY = rec709Luminance(
				meanAt(ptPixels, width, height, Math.floor(width / 2), Math.floor(height / 2), 6, flipY)
					.mean,
			);

			cardGeo.dispose();
			cardMat.dispose();
			const expected = 0.18 / Math.PI;
			return {
				directional1LxCardY: dirY,
				point1CdAt1mCardY: ptY,
				expectedAlbedoOverPi: expected,
				relativeBridgeDelta: Math.abs(dirY - ptY) / Math.max(dirY, 1e-12),
				bridgeMatched:
					Math.abs(dirY - ptY) / Math.max(dirY, 1e-12) < 0.02 &&
					Math.abs(dirY - expected) / expected < 0.05,
			};
		}
		const practicalBridge = await measurePracticalBridge();

		// Nonzero storageExponent renderer witness: Artistic sunGain = 10 at noon pushes
		// peak sky radiance above half-float 60,000 cd/m², exercising power-of-two encoding
		// in sky-background.ts. Since E1 the geographic background is the aerial-perspective
		// background node, which decodes the storage scale itself, so the scene's
		// backgroundIntensity stays 1 and the rendered sky must still match the field.
		const brightSource = geographicSkyFrom({
			...sourceOf(CASES[1]!.utcSeconds),
			atmosphere: { ...SCENE_GEOGRAPHIC_NATURAL_ATMOSPHERE, aerosolOpticalDepth: 0.4 },
			artistic: { sunGain: 10 },
		});
		const brightRead = await read(brightSource);
		const brightLook = attachGeographicPresentation(
			cachedGeographicOpticalProduct(brightSource, 'full')!,
			HOLD,
		);
		const brightSkyTop = meanAt(brightRead.data, width, height, Math.floor(width / 2), 16, 4, flipY);
		const brightSkyY = rec709Luminance(brightSkyTop.mean);
		const topNdcY = 1 - ((16 + 0.5) / height) * 2;
		const topRay = new Vector3(0, topNdcY, 0.5).unproject(camera).sub(camera.position).normalize();
		const expectedBrightSkyY = rec709Luminance(
			brightLook.field.sample([topRay.x, topRay.y, topRay.z]),
		);
		const brightSkyRelativeDelta =
			Math.abs(brightSkyY - expectedBrightSkyY) / Math.max(expectedBrightSkyY, 1);
		const mainThreadBuildsAfter = getGeographicProducerStats().fullBuilds;
		const workerEvaluated = mainThreadBuildsAfter === mainThreadBuildsBefore;
		const nonzeroStorageExponent = {
			storageExponent: brightLook.storageExponent,
			backgroundIntensity: scene.backgroundIntensity,
			expectedBackgroundIntensity: 1,
			nodeDecode: 2 ** -brightLook.storageExponent,
			skyTopY: brightSkyY,
			expectedSkyTopY: expectedBrightSkyY,
			relativeDelta: brightSkyRelativeDelta,
			passed:
				brightLook.storageExponent < 0 &&
				scene.backgroundIntensity === 1 &&
				Number.isFinite(brightSkyY) &&
				brightSkyRelativeDelta < 0.05,
		};

		target.dispose();
		return {
			backend,
			elapsedMs: performance.now() - started,
			width,
			height,
			orientation,
			cases,
			sequence,
			practicalBridge,
			nonzeroStorageExponent,
			workerEvaluated,
			checks: {
				cardMonotonic,
				expectedMonotonic,
				patchSignMatches,
				patchTrack,
				shadowDirection,
				sunDiscVisible,
				moonDiscVisible,
				practicalBridgeMatched: practicalBridge.bridgeMatched,
				nonzeroStorageExponentPassed: nonzeroStorageExponent.passed,
				workerEvaluated,
				patchLiftMorning: (cases.morning as { archPatch: { lift: number } }).archPatch.lift > 1.05,
				patchLiftNoon: (cases.noon as { archPatch: { lift: number } }).archPatch.lift > 1.05,
				noonSunAboveHorizon: (cases.noon as { sun: { altitudeDegrees: number } }).sun.altitudeDegrees > 0,
				duskSunNearHorizon:
					(cases.dusk as { sun: { altitudeDegrees: number } }).sun.altitudeDegrees > 0 &&
					(cases.dusk as { sun: { altitudeDegrees: number } }).sun.altitudeDegrees < 5,
				minus3NoDirect: (cases.minus3 as { sun: { directNormalLux: number } }).sun.directNormalLux === 0,
				minus6NoDirect: (cases.minus6 as { sun: { directNormalLux: number } }).sun.directNormalLux === 0,
				moonUpAtNight: (cases.moon as { moon: { altitudeDegrees: number } }).moon.altitudeDegrees > 0,
			},
			frames,
		};
	}

	return { run };
}
