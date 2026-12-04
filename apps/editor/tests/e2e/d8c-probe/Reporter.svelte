<script lang="ts">
	/**
	 * Observation and readiness for the D8c probe.
	 *
	 * - Counts frames AFTER Threlte's auto-render task (`markRenderedFrame`), so a
	 *   frame number means a submitted render, not a timer tick.
	 * - Resolves readiness only when the model has arrived, every texture sampled
	 *   by a material in the scene has decoded image data, `compileAsync` has
	 *   built every pipeline, the WebGPU queue has drained and 30 further frames
	 *   have rendered.
	 * - Audits the mount (a ray against the real Layout wall / ceiling) and the
	 *   realized emitter (world pose and body-local anchor).
	 * - With `mask=1`, replaces every material with a flat class colour so the
	 *   driver can split fixture, ceiling, wall and floor/furniture pixels.
	 *   `bodyShadow=0` clears castShadow on the fixture's meshes, emulating an
	 *   asset registered with `castShadow: false`.
	 * Test-only; constructs nothing in the product path.
	 */
	import { onMount } from 'svelte';
	import {
		Box3,
		Color,
		Light,
		Matrix4,
		Mesh,
		MeshBasicMaterial,
		Raycaster,
		Texture,
		Vector3,
		type Camera,
		type Material,
		type Object3D
	} from 'three';
	import { useTask, useThrelte } from '@threlte/core';
	import { tryUseCanvasRendererState } from '$lib/render/renderer-context';
	import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import { markFailed, markReady, markRenderedFrame, nextFrames, probe } from './probe-state';

	type Props = {
		bodyId: string;
		lightId: string;
		mount: 'ceiling' | 'wall';
		mountPoint: readonly [number, number, number];
		wallNormal: readonly [number, number, number];
		anchorWorld: readonly [number, number, number];
		anchorLocal: readonly [number, number, number];
		mask: boolean;
		bodyShadow: boolean;
		/** Diagnostic only: override the Scene light's shadow-camera near plane (three default 0.5 m). */
		shadowNear: number | null;
		/** Diagnostic only: material-name suffixes whose meshes do not cast (e.g. bulb, glass). */
		noCast: readonly string[];
		/** P6 patch centres in world metres, or null outside the patch witness. */
		patchPoints?: {
			readonly lid: readonly [number, number, number];
			readonly wall: readonly [number, number, number];
			readonly receiver: readonly [number, number, number];
		} | null;
	};
	let { bodyId, lightId, mount, mountPoint, wallNormal, anchorWorld, anchorLocal, mask, bodyShadow, shadowNear, noCast, patchPoints = null }: Props =
		$props();

	const { scene, camera, renderStage, autoRenderTask } = useThrelte();
	const state = tryUseCanvasRendererState();
	const reflections = useWorldReflections();

	useTask(() => markRenderedFrame(), { stage: renderStage, after: autoRenderTask, autoInvalidate: false });
	// Catalogue materials can be (re)assigned after arrival, so the mask is
	// re-applied before every render once it is armed.
	let maskArmed = false;
	useTask(() => {
		if (maskArmed) applyMask();
		// Shadow maps are render-on-change in the product; the probe's own changes
		// (fixture castShadow cleared, a diagnostic near plane) must re-render them.
		const holder = scene.getObjectByName(`SceneLight:${lightId}`);
		holder?.traverse((object) => {
			const shadowed = object as Light & { shadow?: { camera: { near: number; far: number; updateProjectionMatrix(): void }; needsUpdate: boolean } };
			if (!(object instanceof Light) || !object.castShadow || shadowed.shadow === undefined) return;
			if (shadowNear !== null && shadowed.shadow.camera.near !== shadowNear) {
				shadowed.shadow.camera.near = shadowNear;
				shadowed.shadow.camera.updateProjectionMatrix();
			}
			if (shadowNear !== null || !bodyShadow) shadowed.shadow.needsUpdate = true;
			if (probe.emitterAudit && typeof probe.emitterAudit === 'object') {
				(probe.emitterAudit as Record<string, unknown>).shadowNear = shadowed.shadow.camera.near;
				(probe.emitterAudit as Record<string, unknown>).shadowFar = shadowed.shadow.camera.far;
			}
		});
	}, { stage: renderStage, before: autoRenderTask, autoInvalidate: false });

	function ancestorNamed(object: Object3D, prefix: string): Object3D | null {
		let cursor: Object3D | null = object;
		while (cursor !== null) {
			if (cursor.name.startsWith(prefix)) return cursor;
			cursor = cursor.parent;
		}
		return null;
	}

	function isFixture(object: Object3D): boolean {
		return ancestorNamed(object, `SceneEntity:${bodyId}`) !== null;
	}

	function materialsOf(mesh: Mesh): Material[] {
		return (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(
			(material): material is Material => material !== undefined
		);
	}

	function texturesOf(material: Material): Texture[] {
		return Object.values(material).filter((value): value is Texture => value instanceof Texture);
	}

	function textureReady(texture: Texture): boolean {
		const image = texture.image as
			| (HTMLImageElement & ImageBitmap & { data?: unknown })
			| null
			| undefined;
		if (image === null || image === undefined) return false;
		if (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement) {
			return image.complete && image.naturalWidth > 0;
		}
		if ('data' in image && image.data !== undefined) return image.data !== null;
		return (image.width ?? 0) > 0;
	}

	function pendingTextures(): number {
		let pending = 0;
		scene.traverse((object) => {
			if (!(object instanceof Mesh) || !object.visible) return;
			for (const material of materialsOf(object)) {
				for (const texture of texturesOf(material)) if (!textureReady(texture)) pending += 1;
			}
		});
		return pending;
	}

	function materialFacts(material: Material): Record<string, unknown> {
		const value = material as Material & Record<string, unknown>;
		const hex = (key: string) => (value[key] as { getHexString?: () => string } | undefined)?.getHexString?.() ?? null;
		const has = (key: string) => value[key] !== undefined && value[key] !== null;
		return {
			type: material.type,
			name: material.name,
			color: hex('color'),
			roughness: value.roughness ?? null,
			roughnessMap: has('roughnessMap'),
			metalness: value.metalness ?? null,
			metalnessMap: has('metalnessMap'),
			transmission: value.transmission ?? 0,
			transmissionMap: has('transmissionMap'),
			thickness: value.thickness ?? null,
			ior: value.ior ?? null,
			transparent: material.transparent,
			opacity: material.opacity,
			emissive: hex('emissive'),
			emissiveIntensity: value.emissiveIntensity ?? null,
			emissiveMap: has('emissiveMap'),
			colourMap: has('map'),
			side: material.side,
			colorSpaceMap: (value.map as Texture | undefined)?.colorSpace ?? null,
			colorSpaceMR: (value.metalnessMap as Texture | undefined)?.colorSpace ?? null
		};
	}

	function audit(): void {
		const fixtureMeshes: Mesh[] = [];
		const layoutMeshes: Mesh[] = [];
		const seen = new Map<string, Record<string, unknown>>();
		let meshes = 0;
		scene.updateMatrixWorld(true);
		scene.traverse((object) => {
			if (!(object instanceof Mesh)) return;
			meshes += 1;
			if (isFixture(object)) {
				fixtureMeshes.push(object);
				for (const material of materialsOf(object)) {
					if (!seen.has(material.uuid)) seen.set(material.uuid, materialFacts(material));
				}
			} else if (object.visible) layoutMeshes.push(object);
		});
		probe.meshes = meshes;
		probe.materials = [...seen.values()];
		// P6: the realized draw flags per primitive, so glass/bulb exclusion is
		// read from the actual meshes rather than inferred from the capture.
		(probe as Record<string, unknown>).fixtureParts = fixtureMeshes.map((mesh) => ({
			name: mesh.name,
			material: materialsOf(mesh)[0]?.name ?? null,
			castShadow: mesh.castShadow,
			receiveShadow: mesh.receiveShadow
		}));

		// Mount: a ray from inside the room toward the datum, against everything but the fixture.
		const raycaster = new Raycaster();
		const datum = new Vector3(...mountPoint);
		const direction =
			mount === 'wall' ? new Vector3(-wallNormal[0], -wallNormal[1], -wallNormal[2]) : new Vector3(0, 1, 0);
		const origin = datum.clone().addScaledVector(direction, -1.0);
		raycaster.set(origin, direction);
		const hits = raycaster.intersectObjects(layoutMeshes, false);
		const hit = hits[0] ?? null;
		const body = scene.getObjectByName(`SceneEntity:${bodyId}`) ?? null;
		const lightHolder = scene.getObjectByName(`SceneLight:${lightId}`) ?? null;
		let light: Light | null = null;
		lightHolder?.traverse((object) => {
			if (light === null && object instanceof Light) light = object as Light;
		});
		probe.mountAudit = {
			mount,
			datum: mountPoint,
			hitObject: hit?.object.name ?? null,
			hitPoint: hit ? hit.point.toArray().map((v) => Number(v.toFixed(5))) : null,
			// Signed gap from the surface to the fixture datum, along the ray (metres).
			datumMinusSurface: hit ? Number((datum.clone().sub(hit.point).dot(direction)).toFixed(5)) : null
		};
		if (light !== null && body !== null) {
			const realized = light as Light;
			const world = realized.getWorldPosition(new Vector3());
			// The GLB's own frame: the presentation group under the entity's placement.
			const frame = body.children[0]?.children[0] ?? body;
			const inverse = new Matrix4().copy(frame.matrixWorld).invert();
			const local = world.clone().applyMatrix4(inverse);
			const target = (realized as Light & { target?: Object3D }).target;
			const aim = target ? target.getWorldPosition(new Vector3()).sub(world).normalize() : null;
			probe.emitterAudit = {
				type: realized.type,
				intensity: realized.intensity,
				distance: (realized as Light & { distance?: number }).distance ?? null,
				decay: (realized as Light & { decay?: number }).decay ?? null,
				angle: (realized as Light & { angle?: number }).angle ?? null,
				penumbra: (realized as Light & { penumbra?: number }).penumbra ?? null,
				castShadow: realized.castShadow,
				reach: (realized as Light & { distance?: number }).distance ?? null,
				casterDistanceMeters: (() => {
					let nearest = Number.POSITIVE_INFINITY;
					for (const mesh of fixtureMeshes) {
						const positions = mesh.geometry.getAttribute('position');
						if (positions === undefined) continue;
						mesh.updateWorldMatrix(true, false);
						for (let index = 0; index < positions.count; index += 1) {
							const vertex = new Vector3().fromBufferAttribute(positions, index).applyMatrix4(mesh.matrixWorld);
							nearest = Math.min(nearest, vertex.distanceTo(world));
						}
					}
					return Number.isFinite(nearest) ? Number(nearest.toFixed(6)) : null;
				})(),
				world: world.toArray().map((v) => Number(v.toFixed(5))),
				expectedWorld: anchorWorld,
				bodyLocal: local.toArray().map((v) => Number(v.toFixed(5))),
				expectedLocal: anchorLocal,
				error: Number(world.distanceTo(new Vector3(...anchorWorld)).toFixed(6)),
				aim: aim?.toArray().map((v) => Number(v.toFixed(4))) ?? null
			};
		} else {
			probe.emitterAudit = { light: light !== null, body: body !== null };
		}
		// Contact: the real fixture geometry against the real surface (not the datum).
		const bounds = new Box3();
		for (const mesh of fixtureMeshes) bounds.expandByObject(mesh);
		const surface = hit ? (mount === 'wall' ? hit.point.dot(new Vector3(-wallNormal[0], 0, -wallNormal[2])) : hit.point.y) : null;
		const frame = body?.children[0]?.children[0];
		(probe.mountAudit as Record<string, unknown>).fixtureBounds = {
			min: bounds.min.toArray().map((v) => Number(v.toFixed(4))),
			max: bounds.max.toArray().map((v) => Number(v.toFixed(4)))
		};
		// Positive: the deepest fixture point is that far INSIDE the surface; negative: a gap.
		(probe.mountAudit as Record<string, unknown>).contactDepth =
			surface === null ? null : Number((Math.max(
				...[bounds.min, bounds.max].flatMap((a) => [bounds.min, bounds.max].map((b) =>
					mount === 'wall' ? a.x * -wallNormal[0] + b.z * -wallNormal[2] : a.y))
			) - surface).toFixed(5));
		(probe.mountAudit as Record<string, unknown>).presentation = frame
			? { position: frame.position.toArray(), scale: frame.scale.toArray(), quaternion: frame.quaternion.toArray() }
			: null;
		if (patchPoints !== null) {
			const target = camera.current;
			const canvas = state?.renderer?.domElement;
			if (target !== null && canvas !== null && canvas !== undefined) {
				const projected: Record<string, unknown> = {};
				for (const [name, point] of Object.entries(patchPoints)) {
					const screen = new Vector3(...point).project(target);
					const x = (screen.x * 0.5 + 0.5) * canvas.clientWidth;
					const y = (-screen.y * 0.5 + 0.5) * canvas.clientHeight;
					projected[name] = {
						world: point,
						x: Number(x.toFixed(2)),
						y: Number(y.toFixed(2)),
						visible:
							screen.z > -1 &&
							screen.z < 1 &&
							x >= 0 &&
							y >= 0 &&
							x < canvas.clientWidth &&
							y < canvas.clientHeight
					};
				}
				(window as Window & { __P6_PATCHES__?: unknown }).__P6_PATCHES__ = projected;
			}
		}
		if (!bodyShadow) for (const mesh of fixtureMeshes) mesh.castShadow = false;
		for (const mesh of fixtureMeshes) {
			if (materialsOf(mesh).some((material) => noCast.some((suffix) => material.name.endsWith(suffix)))) mesh.castShadow = false;
		}
		const reflectionMaterials: Array<{
			name: string;
			metalness: number | null;
			roughness: number | null;
			hasEnvMap: boolean;
			envMapIntensity: number | null;
		}> = [];
		const glowPrimitives: Array<{
			mesh: string;
			material: string;
			emissive: string | null;
			emissiveIntensity: number | null;
			castShadow: boolean;
		}> = [];
		for (const mesh of fixtureMeshes) {
			for (const material of materialsOf(mesh)) {
				const rec = material as Material & {
					metalness?: number;
					roughness?: number;
					envMap?: unknown;
					envMapIntensity?: number;
					emissive?: Color;
					emissiveIntensity?: number;
				};
				const hasEnvMap = rec.envMap !== undefined && rec.envMap !== null;
				reflectionMaterials.push({
					name: material.name,
					metalness: typeof rec.metalness === 'number' ? rec.metalness : null,
					roughness: typeof rec.roughness === 'number' ? rec.roughness : null,
					hasEnvMap,
					envMapIntensity: typeof rec.envMapIntensity === 'number' ? rec.envMapIntensity : null
				});
				const emissiveHex = rec.emissive?.getHexString?.() ?? null;
				const emissiveIntensity = typeof rec.emissiveIntensity === 'number' ? rec.emissiveIntensity : null;
				if (emissiveHex !== null && emissiveHex !== '000000' && (emissiveIntensity ?? 1) > 0) {
					glowPrimitives.push({
						mesh: mesh.name,
						material: material.name,
						emissive: emissiveHex,
						emissiveIntensity,
						castShadow: mesh.castShadow
					});
				}
			}
		}
		probe.reflectionAudit = {
			hasScope: reflections !== undefined,
			revision: reflections?.revision ?? null,
			fixtureMeshCount: fixtureMeshes.length,
			fixtureMaterialsWithEnvMap: reflectionMaterials.filter((m) => m.hasEnvMap).length,
			fixtureMaterials: reflectionMaterials
		};
		probe.glowAudit = {
			emittingPrimitives: glowPrimitives.length,
			primitives: glowPrimitives
		};
	}

	const CLASS = {
		fixture: new Color(1, 0, 0),
		ceiling: new Color(0, 0, 1),
		wall: new Color(0, 1, 0),
		receiver: new Color(1, 1, 0),
		floor: new Color(0, 1, 1),
		other: new Color(1, 0, 1),
		background: new Color(0, 0, 0)
	};

	function classify(object: Object3D): keyof typeof CLASS {
		if (isFixture(object)) return 'fixture';
		const name = object.name;
		if (name.startsWith('VisitorCeiling:') || ancestorNamed(object, 'SceneEntity:salon-ceiling') || ancestorNamed(object, 'SceneEntity:gallery-ceiling')) return 'ceiling';
		if (name.startsWith('VisitorPhysicalWall:')) return 'wall';
		if (name.startsWith('VisitorFloor:') || ancestorNamed(object, 'SceneEntity:salon-rug') || ancestorNamed(object, 'SceneEntity:salon-floor') || ancestorNamed(object, 'SceneEntity:gallery-floor')) return 'floor';
		if (ancestorNamed(object, 'SceneEntity:salon-') || ancestorNamed(object, 'SceneEntity:gallery-')) return 'receiver';
		if (ancestorNamed(object, 'SceneEntities') || ancestorNamed(object, 'VisitorLayout')) return 'other';
		return 'background';
	}

	const flats = new Map<string, MeshBasicMaterial>();
	for (const [key, color] of Object.entries(CLASS)) {
		const material = new MeshBasicMaterial({ color });
		material.toneMapped = false;
		flats.set(key, material);
	}

	function applyMask(): void {
		scene.background = CLASS.background.clone();
		scene.environment = null;
		scene.fog = null;
		scene.traverse((object) => {
			if (!(object instanceof Mesh)) return;
			if (object.name.startsWith('VisitorFloorShadow:')) {
				object.visible = false;
				return;
			}
			const cls = classify(object);
			object.material = flats.get(cls)!;
		});
	}

	onMount(() => {
		let cancelled = false;
		void (async () => {
			try {
				const deadline = performance.now() + 60_000;
				const timedOut = (what: string) => {
					if (performance.now() > deadline) throw new Error(`readiness timed out: ${what}`);
				};
				while (!cancelled && (state?.renderer == null || !probe.modelDrawn)) {
					timedOut('renderer/model');
					await nextFrames(1);
				}
				if (reflections !== undefined) {
					await reflections.settled();
				}
				await nextFrames(5);
				audit();
				if (mask) {
					applyMask();
					maskArmed = true;
				}
				while (!cancelled) {
					probe.texturesPending = pendingTextures();
					if (probe.texturesPending === 0) break;
					timedOut(`${probe.texturesPending} textures`);
					await nextFrames(1);
				}
				const renderer = state!.renderer!;
				await renderer.compileAsync(scene, camera.current as Camera);
				probe.compiled = true;
				const device = (renderer as unknown as { backend?: { device?: { queue: { onSubmittedWorkDone(): Promise<void> } } } }).backend?.device;
				if (device) await device.queue.onSubmittedWorkDone();
				await nextFrames(30);
				if (device) await device.queue.onSubmittedWorkDone();
				const info = renderer.info;
				probe.drawCalls = info?.render?.calls ?? null;
				probe.triangles = info?.render?.triangles ?? null;
				probe.generation = state?.generation ?? null;
				markReady();
			} catch (error) {
				markFailed(error instanceof Error ? error.message : String(error));
			}
		})();
		return () => {
			cancelled = true;
		};
	});
</script>
