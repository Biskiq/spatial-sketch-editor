<script lang="ts">
	/**
	 * The developed **Room strip** on the Stage.
	 *
	 * One Space's boundary Walls as one band. The canonical Walls are still the
	 * only geometry authority; they are hidden by their own reading and re-drawn
	 * here from each panel's developed mesh. The sheet is the Wall sheet's vellum
	 * and ink so the two readings cannot look like two features, and every
	 * Opening void, sill and head is the as-built one.
	 *
	 * Virtual edges are the labelled gaps: a dashed frame and a length tag, never
	 * a body, never a pick target.
	 */
	import { T, useThrelte } from '@threlte/core';
	import {
		BufferAttribute,
		BufferGeometry,
		CanvasTexture,
		DoubleSide,
		Group,
		LineBasicMaterial,
		LineDashedMaterial,
		LineSegments,
		Mesh,
		MeshBasicMaterial,
		Sprite,
		SpriteMaterial
	} from 'three';
	import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';

	import { roomUnroll } from '$lib/authoring/layout/room-unroll-store.svelte';
	import type {
		RoomUnrollGapPanel,
		RoomUnrollStrip,
		RoomUnrollWallPanel
	} from '$lib/layout/room-unroll';
	import { roomUnrollGapLabel, roomUnrollWorldPoint } from '$lib/layout/room-unroll-pick';

	let {
		geometry,
		selectedWallId = null
	}: {
		geometry: CompiledLayoutGeometry;
		selectedWallId?: string | null;
	} = $props();

	const { invalidate } = useThrelte();
	const root = new Group();
	root.name = 'StageRoomUnroll';
	root.renderOrder = 2;
	root.visible = false;

	/** Everything built from one strip; replaced whole when the strip changes. */
	const built = new Group();
	root.add(built);

	const sheetMaterial = new MeshBasicMaterial({
		fog: false,
		color: 0xe9dfca,
		side: DoubleSide,
		toneMapped: false,
		polygonOffset: true,
		polygonOffsetFactor: -1,
		polygonOffsetUnits: -1
	});
	const contourMaterial = new LineBasicMaterial({
		fog: false,
		color: 0x4d4a43,
		toneMapped: false,
		depthTest: false,
		depthWrite: false,
		transparent: true,
		opacity: 0.95
	});
	const gridMaterial = new LineBasicMaterial({
		fog: false,
		color: 0xb6a783,
		toneMapped: false,
		transparent: true,
		opacity: 0.28,
		depthTest: false,
		depthWrite: false
	});
	const referenceMaterial = new LineDashedMaterial({
		fog: false,
		color: 0x777b72,
		toneMapped: false,
		dashSize: 0.18,
		gapSize: 0.13,
		transparent: true,
		opacity: 0.65,
		depthWrite: false
	});
	const gapMaterial = new LineDashedMaterial({
		fog: false,
		color: 0x5a6470,
		toneMapped: false,
		dashSize: 0.14,
		gapSize: 0.1,
		transparent: true,
		opacity: 0.9,
		depthWrite: false
	});

	const disposables: { dispose(): void }[] = [];
	let builtStrip: RoomUnrollStrip | null = null;

	function clearBuilt(): void {
		for (const child of [...built.children]) built.remove(child);
		for (const item of disposables.splice(0)) item.dispose();
	}

	function addLines(
		positions: number[],
		material: LineBasicMaterial | LineDashedMaterial,
		name: string,
		parent: Group,
	): void {
		if (positions.length === 0) return;
		const geometry = new BufferGeometry();
		geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
		geometry.computeBoundingSphere();
		const lines = new LineSegments(geometry, material);
		lines.name = name;
		lines.frustumCulled = false;
		if (material instanceof LineDashedMaterial) lines.computeLineDistances();
		disposables.push(geometry);
		parent.add(lines);
	}

	function panelSheet(panel: RoomUnrollWallPanel, positions: number[]): void {
		for (const triangle of panel.mesh.triangles) {
			if (triangle.void === true) continue;
			const [a, b, c] = triangle.indices;
			for (const index of [a, b, c]) {
				const vertex = panel.mesh.vertices[index]!;
				positions.push(
					...roomUnrollWorldPoint(
						builtStrip!,
						panel,
						vertex.sheet,
						vertex.lateral,
						vertex.height,
					),
				);
			}
		}
	}

	function panelContour(panel: RoomUnrollWallPanel): number[] {
		// One edge belongs to the drawn surface only where it borders a void or a
		// different face: welding by developed (sheet, lateral, height) position
		// keeps adjacent cells from drawing a tick at every sample.
		const counts = new Map<string, { a: number; b: number; count: number; faces: Set<string> }>();
		const keyOf = (index: number): string => {
			const vertex = panel.mesh.vertices[index]!;
			const round = (value: number): number => Math.round(value * 1e6) / 1e6;
			return `${round(vertex.sheet)},${round(vertex.lateral)},${round(vertex.height)}`;
		};
		for (const triangle of panel.mesh.triangles) {
			if (triangle.void === true) continue;
			const [a, b, c] = triangle.indices;
			for (const [from, to] of [
				[a, b],
				[b, c],
				[c, a],
			] as const) {
				const aKey = keyOf(from);
				const bKey = keyOf(to);
				const key = aKey < bKey ? `${aKey}|${bKey}` : `${bKey}|${aKey}`;
				const entry = counts.get(key);
				if (entry === undefined) counts.set(key, { a: from, b: to, count: 1, faces: new Set([triangle.face]) });
				else {
					entry.count += 1;
					entry.faces.add(triangle.face);
				}
			}
		}
		const positions: number[] = [];
		for (const edge of counts.values()) {
			if (edge.count !== 1 && edge.faces.size === 1) continue;
			const from = panel.mesh.vertices[edge.a]!;
			const to = panel.mesh.vertices[edge.b]!;
			positions.push(
				...roomUnrollWorldPoint(builtStrip!, panel, from.sheet, from.lateral, from.height),
				...roomUnrollWorldPoint(builtStrip!, panel, to.sheet, to.lateral, to.height),
			);
		}
		return positions;
	}

	function panelGrid(panel: RoomUnrollWallPanel): number[] {
		const positions: number[] = [];
		const lateral = panel.thicknessMeters / 2 + 0.003;
		const step = 0.5;
		for (let sheet = step; sheet < panel.lengthMeters - 1e-9; sheet += step) {
			positions.push(
				...roomUnrollWorldPoint(builtStrip!, panel, sheet, lateral, 0.02),
				...roomUnrollWorldPoint(builtStrip!, panel, sheet, lateral, panel.heightMeters - 0.02),
			);
		}
		for (let height = 1; height < panel.heightMeters - 0.05; height += 1) {
			for (let sheet = 0; sheet < panel.lengthMeters - 1e-9; sheet += step) {
				const next = Math.min(panel.lengthMeters, sheet + step);
				positions.push(
					...roomUnrollWorldPoint(builtStrip!, panel, sheet, lateral, height),
					...roomUnrollWorldPoint(builtStrip!, panel, next, lateral, height),
				);
			}
		}
		// Station ruler in whole metres, with the five-metre ticks taller.
		for (let sheet = 1; sheet < panel.lengthMeters - 1e-9; sheet += 1) {
			positions.push(
				...roomUnrollWorldPoint(builtStrip!, panel, sheet, lateral, 0.02),
				...roomUnrollWorldPoint(
					builtStrip!,
					panel,
					sheet,
					lateral,
					Math.abs(sheet % 5) < 1e-9 ? 0.34 : 0.16,
				),
			);
		}
		return positions;
	}

	function panelReference(panel: RoomUnrollWallPanel): number[] {
		// The as-built line, in the world, at the panel's own base. The Room's
		// canonical Walls are hidden while unrolled; this keeps the creator's
		// place without drawing a second body.
		const wall = wallById(panel.wallId);
		if (wall === undefined) return [];
		const positions: number[] = [];
		const samples = wall.samples;
		const closed =
			samples.length > 2 &&
			Math.hypot(
				samples[0]!.point[0] - samples.at(-1)!.point[0],
				samples[0]!.point[1] - samples.at(-1)!.point[1],
			) < 1e-4;
		const edgeCount = closed ? samples.length : samples.length - 1;
		for (const height of [panel.baseY + 0.02, panel.baseY + panel.heightMeters]) {
			for (let index = 0; index < edgeCount; index += 1) {
				const start = samples[index]!;
				const end = samples[(index + 1) % samples.length]!;
				positions.push(start.point[0], height, start.point[1], end.point[0], height, end.point[1]);
			}
		}
		return positions;
	}

	function wallById(wallId: string) {
		return geometry.walls.find((candidate) => candidate.wallId === wallId);
	}

	/** The Wall panels a gap joins; a gap with no Wall beside it has no place to stand. */
	function gapNeighbours(gap: RoomUnrollGapPanel): RoomUnrollWallPanel[] {
		const strip = builtStrip!;
		return [strip.panels[gap.panelIndex - 1], strip.panels[gap.panelIndex + 1]].filter(
			(panel): panel is RoomUnrollWallPanel => panel?.kind === 'wall',
		);
	}

	/**
	 * The gap's frame carrier and its lift onto the neighbours' highest base: a gap
	 * between panels on different bases must not dip to the first panel's floor.
	 */
	function gapBase(gap: RoomUnrollGapPanel): { panel: RoomUnrollWallPanel; lift: number } | null {
		const neighbours = gapNeighbours(gap);
		const [panel] = neighbours;
		if (panel === undefined) return null;
		return {
			panel,
			lift: Math.max(...neighbours.map((neighbour) => neighbour.baseY)) - panel.baseY,
		};
	}

	function gapFrame(gap: RoomUnrollGapPanel, height: number): number[] {
		const strip = builtStrip!;
		const base = gapBase(gap);
		if (base === null) return [];
		// A gap has no body, so its frame stands on the neighbours' tallest line
		// and sits on the strip plane at zero thickness.
		const bottom = base.lift;
		const top = bottom + Math.max(0.4, height);
		// `roomUnrollWorldPoint`'s sheet coordinate is panel-local, while a gap's ends
		// are strip-local: rebase both ends onto the carrier panel.
		const start = gap.stripStart - base.panel.stripStart;
		const end = start + gap.lengthMeters;
		const positions: number[] = [];
		positions.push(
			...roomUnrollWorldPoint(strip, base.panel, end, 0, bottom),
			...roomUnrollWorldPoint(strip, base.panel, end, 0, top),
		);
		positions.push(
			...roomUnrollWorldPoint(strip, base.panel, start, 0, bottom),
			...roomUnrollWorldPoint(strip, base.panel, start, 0, top),
		);
		positions.push(
			...roomUnrollWorldPoint(strip, base.panel, start, 0, top),
			...roomUnrollWorldPoint(strip, base.panel, end, 0, top),
		);
		return positions;
	}

	/** A screen-facing mono tag on a canvas sprite; the shell's Paper ink. */
	function gapLabel(gap: RoomUnrollGapPanel, height: number): Sprite | null {
		if (typeof document === 'undefined') return null;
		const strip = builtStrip!;
		const base = gapBase(gap);
		if (base === null) return null;
		const text = roomUnrollGapLabel(gap);
		const canvas = document.createElement('canvas');
		const ratio = 2;
		const width = 132;
		const heightPx = 34;
		canvas.width = width * ratio;
		canvas.height = heightPx * ratio;
		const context = canvas.getContext('2d');
		if (context === null) return null;
		context.scale(ratio, ratio);
		context.fillStyle = 'rgba(233, 223, 202, 0.92)';
		context.strokeStyle = 'rgba(90, 100, 112, 0.9)';
		context.lineWidth = 1;
		context.beginPath();
		context.roundRect(0.5, 0.5, width - 1, heightPx - 1, 5);
		context.fill();
		context.stroke();
		context.fillStyle = '#3c4249';
		context.font = '500 15px ui-monospace, SFMono-Regular, Menlo, monospace';
		context.textAlign = 'center';
		context.textBaseline = 'middle';
		context.fillText(text, width / 2, heightPx / 2 + 0.5);
		const texture = new CanvasTexture(canvas);
		const material = new SpriteMaterial({ map: texture, depthTest: false, toneMapped: false });
		const sprite = new Sprite(material);
		sprite.center.set(0.5, 0);
		sprite.scale.set(1.32, 0.34, 1);
		const mid = gap.stripStart + gap.lengthMeters / 2 - base.panel.stripStart;
		const point = roomUnrollWorldPoint(
			strip,
			base.panel,
			mid,
			0,
			base.lift + Math.max(0.4, height) + 0.08,
		);
		sprite.position.set(point[0], point[1], point[2]);
		disposables.push(texture, material);
		return sprite;
	}

	$effect(() => {
		const state = roomUnroll.state;
		const strip = state?.strip ?? null;
		if (strip === null || strip === builtStrip) {
			if (strip === null) {
				clearBuilt();
				builtStrip = null;
				root.visible = false;
				invalidate();
			}
			return;
		}
		builtStrip = strip;
		clearBuilt();
		for (const panel of strip.panels) {
			if (panel.kind === 'gap') continue;
			const positions: number[] = [];
			panelSheet(panel, positions);
			if (positions.length > 0) {
				const geometry = new BufferGeometry();
				geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
				geometry.computeBoundingSphere();
				const material = sheetMaterial.clone();
				disposables.push(geometry, material);
				const mesh = new Mesh(geometry, material);
				mesh.name = `RoomUnrollPanel:${panel.wallId}`;
				mesh.frustumCulled = false;
				built.add(mesh);
			}
			const contour = contourMaterial.clone();
			disposables.push(contour);
			addLines(panelContour(panel), contour, `RoomUnrollContour:${panel.wallId}`, built);
			addLines(panelGrid(panel), gridMaterial, `RoomUnrollGrid:${panel.wallId}`, built);
			addLines(panelReference(panel), referenceMaterial, `RoomUnrollAsBuilt:${panel.wallId}`, built);
		}
		const tallest = Math.max(
			0.4,
			...strip.panels.map((panel) =>
				panel.kind === 'wall' ? panel.heightMeters : 0,
			),
		);
		for (const panel of strip.panels) {
			if (panel.kind !== 'gap') continue;
			addLines(gapFrame(panel, tallest), gapMaterial, `RoomUnrollGap:${panel.index}`, built);
			const label = gapLabel(panel, tallest);
			if (label !== null) built.add(label);
		}
		root.visible = true;
		invalidate();
	});

	$effect(() => {
		// The selected Wall's panel inks gold on its sheet and its contour. The effect
		// reads the live strip so a rebuild re-inks, while the build itself never reads
		// selection (a panel press must not rebuild the whole band).
		const state = roomUnroll.state;
		if (state === null) return;
		const isSelected = (suffix: string) => suffix === selectedWallId;
		for (const child of built.children) {
			if (child instanceof Mesh && child.name.startsWith('RoomUnrollPanel:')) {
				const material = child.material;
				if (material instanceof MeshBasicMaterial)
					material.color.set(
						isSelected(child.name.slice('RoomUnrollPanel:'.length)) ? 0xefe4c8 : 0xe9dfca,
					);
			} else if (child instanceof LineSegments && child.name.startsWith('RoomUnrollContour:')) {
				const material = child.material;
				if (material instanceof LineBasicMaterial)
					material.color.set(
						isSelected(child.name.slice('RoomUnrollContour:'.length)) ? 0xb9932f : 0x4d4a43,
					);
			}
		}
		invalidate();
	});

	$effect(() => () => {
		clearBuilt();
		sheetMaterial.dispose();
		contourMaterial.dispose();
		gridMaterial.dispose();
		referenceMaterial.dispose();
		gapMaterial.dispose();
	});
</script>

<T is={root} />
