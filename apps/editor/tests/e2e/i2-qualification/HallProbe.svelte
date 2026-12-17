<script lang="ts">
	/**
	 * Read-only I2 observation of the mounted World: the skylight producer's
	 * stats (surface epoch, residency, D1), the Canvas's optical capacity ledger
	 * and renderer memory. Camera moves and the capacity limit are the only
	 * controls; both go through the same objects the product uses.
	 */
	import { useThrelte } from '@threlte/core';
	import { Raycaster, Vector3, type Mesh, type Object3D, type PerspectiveCamera } from 'three';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';

	let { camera }: { camera: () => PerspectiveCamera | undefined } = $props();
	const { scene, invalidate, renderer } = useThrelte();
	const owner = useCanvasRendererState();
	const reflection = useWorldReflections()!;
	function read() {
		const skylight = reflection.skylightStats() as Record<string, unknown> | undefined;
		// The imported GLB's own panel mesh, not the generic fallback.
		let screen = 0;
		scene.traverse((object) => {
			if ((object as Mesh).isMesh && object.name === 'i2-screen-panel') screen += 1;
		});
		const info = renderer.info as { memory?: { geometries?: number; textures?: number } };
		const view = camera();
		return {
			backend: owner.backend,
			now: performance.now(),
			camera: view ? view.position.toArray().map((v) => Number(v.toFixed(2))) : null,
			skylight: skylight ?? null,
			capacity: owner.opticalCapacity.stats(),
			coordinator: owner.opticalCoordinator?.stats() ?? null,
			screenMeshes: screen,
			device: (() => {
				const backend = (renderer as unknown as { backend: { device?: { limits: Record<string, number> }; parameters?: { requiredLimits?: object } } }).backend;
				return { sampled: backend.device?.limits.maxSampledTexturesPerShaderStage ?? null, required: backend.parameters?.requiredLimits ?? null };
			})(),
			memory: { geometries: info.memory?.geometries ?? 0, textures: info.memory?.textures ?? 0 },
		};
	}
	type Receiver = { name: string; from: number[]; toward: number[] };
	const rgb = (v: readonly number[]) => v.map((x) => Number(x.toPrecision(5)));
	const luminance = (v: readonly number[]) => 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
	/**
	 * The installed X1 illumination at each receiver (scene-linear irradiance per
	 * term), where it lands on screen, and the display exposure in force. Read
	 * only: casting against the drawn scene, sampling the published field.
	 */
	function illumination(receivers: readonly Receiver[]) {
		const field = reflection.illumination;
		const view = camera();
		const caster = new Raycaster();
		const meshes: Object3D[] = [];
		scene.traverse((object) => {
			if ((object as Mesh).isMesh && object.visible) meshes.push(object);
		});
		const canvas = renderer.domElement.getBoundingClientRect();
		const exposure = (renderer as unknown as { toneMappingExposure: number }).toneMappingExposure;
		return {
			field: field && { key: field.key, generation: field.generation, source: field.source, qualified: field.qualified },
			exposure,
			toneMapping: (renderer as unknown as { toneMapping: number }).toneMapping,
			receivers: receivers.map(({ name, from, toward }) => {
				caster.set(new Vector3(...from), new Vector3(...toward).normalize());
				const hit = caster.intersectObjects(meshes, false).find((h) => h.face);
				if (!hit) return { name, hit: null };
				const normal = hit.face!.normal.clone().transformDirection(hit.object.matrixWorld);
				if (normal.dot(caster.ray.direction) > 0) normal.negate();
				const position = hit.point.toArray() as [number, number, number];
				const terms = field?.sample(position, normal.toArray() as [number, number, number]) ?? null;
				let pixel: [number, number] | null = null;
				let visible = false;
				if (view) {
					const eye = view.getWorldPosition(new Vector3());
					caster.set(eye, hit.point.clone().sub(eye).normalize());
					const first = caster.intersectObjects(meshes, false)[0];
					visible = first !== undefined && first.point.distanceTo(hit.point) < 0.05;
					const ndc = hit.point.clone().project(view);
					if (Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1 && ndc.z <= 1)
						pixel = [Math.round(((ndc.x + 1) / 2) * canvas.width), Math.round(((1 - ndc.y) / 2) * canvas.height)];
				}
				const total = terms
					? luminance(terms.sky) + luminance(terms.direct) + luminance(terms.firstDiffuse) + luminance(terms.higherDiffuse)
					: null;
				const materials = (hit.object as Mesh).material as unknown;
				const used = (Array.isArray(materials) ? materials[hit.face!.materialIndex] : materials) as
					| { type?: string; color?: { getHexString(): string } }
					| undefined;
				return {
					name,
					object: hit.object.name || hit.object.type,
					/** The drawn material: an unlit one shows none of the field. */
					material: used && { type: used.type, color: used.color?.getHexString() },
					/** Whether the camera sees this point (else `pixel` shows what hides it). */
					visible,
					position: rgb(position),
					normal: rgb(normal.toArray()),
					pixel,
					terms: terms && {
						sky: rgb(terms.sky),
						direct: rgb(terms.direct),
						firstDiffuse: rgb(terms.firstDiffuse),
						higherDiffuse: rgb(terms.higherDiffuse),
					},
					/** Total irradiance luminance (lux-equivalent, before any display gain). */
					total: total === null ? null : Number(total.toPrecision(5)),
				};
			}),
		};
	}
	Object.assign(window, {
		i2Read: read,
		i2Illumination: illumination,
		i2Camera(position: [number, number, number], target: [number, number, number]) {
			const view = camera();
			if (!view) throw new Error('No camera');
			view.position.set(...position);
			view.lookAt(...target);
			view.updateMatrixWorld();
			invalidate();
			return read();
		},
		i2Limits(limits: { gpu: number; cpu: number }) {
			owner.opticalCapacity.setLimits(limits);
			return owner.opticalCapacity.stats();
		},
	});
</script>
