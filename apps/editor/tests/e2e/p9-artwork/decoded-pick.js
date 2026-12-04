/**
 * Run in a signed-in local editor tab after the production Stage reports ready.
 * Pass the script to agent-browser eval in the task-owned browser session.
 */
(async () => {
	const host = document.querySelector('[data-canvas-host="stage"][data-phase="ready"]');
	if (!(host instanceof HTMLElement)) throw new Error('The production Stage has not initialized.');

	const lib = '/src/lib';
	const pickModule = `${lib}/authoring/scene/scene-pick-source.ts`;
	const moduleSource = await (await fetch(pickModule)).text();
	const threeUrl = moduleSource.match(/"([^"]*\/three\.js[^"]*)"/)?.[1];
	if (!threeUrl) throw new Error('Could not locate the Stage Three module.');
	const [
		three, { createScenePickSource }, { createArtworkScope }, { createSceneArtworkRepresentation },
		{ describeSceneArtwork }, { createMaterialStore }, { createGeometryStore }, { tagRenderIdentity },
		{ createArtworkAlphaCache },
	] = await Promise.all([
		import(threeUrl),
		import(pickModule),
		import(`${lib}/render/artwork/artwork-scope.ts`),
		import(`${lib}/render/scene-artwork-representation.ts`),
		import(`${lib}/render/artwork/artwork-render-description.ts`),
		import(`${lib}/render/resources/material-store.ts`),
		import(`${lib}/render/resources/geometry-store.ts`),
		import(`${lib}/render/render-identity.ts`),
		import(`${lib}/render/artwork/artwork-alpha.ts`),
	]);

	const width = 130;
	const height = 90;
	const sourceCanvas = document.createElement('canvas');
	sourceCanvas.width = width;
	sourceCanvas.height = height;
	const ctx = sourceCanvas.getContext('2d');
	if (ctx === null) throw new Error('2D decoding witness is unavailable.');
	const pixels = ctx.createImageData(width, height);
	for (let i = 0; i < width * height; i++) pixels.data.set([64, 96, 160, 255], i * 4);
	/** @param {number} x @param {number} y @param {number} value */
	const alpha = (x, y, value) => { pixels.data[(y * width + x) * 4 + 3] = value; };
	alpha(20, 20, 0);
	alpha(21, 21, 0);
	for (let y = 29; y <= 31; y++) {
		for (let x = 29; x <= 31; x++) alpha(x, y, x === 30 && y === 30 ? 255 : 0);
	}
	// The four adjacent source texels straddle both 64 px tile boundaries.
	alpha(63, 63, 0);
	alpha(64, 63, 255);
	alpha(63, 64, 0);
	alpha(64, 64, 255);
	ctx.putImageData(pixels, 0, 0);
	const blob = await new Promise((resolve) => sourceCanvas.toBlob(resolve, 'image/png'));
	const bytes = new Uint8Array(await blob.arrayBuffer());
	const source = { kind: 'image', assetId: '00000000-0000-4000-8000-000000000091', pixelWidth: width, pixelHeight: height };
	const artwork = { kind: 'artwork', id: 'p9-print', name: 'P9 print', source, widthMeters: 1.3, position: [0, 0, 1], rotation: [0, 0, 0] };
	const scene = { entities: [artwork], materials: [], textures: [] };
	const pick = createScenePickSource();
	const images = createArtworkScope(async () => ({ bytes, mime: blob.type }), true);
	const store = createMaterialStore();
	const geometry = createGeometryStore();
	const representation = createSceneArtworkRepresentation({ store, geometry, onRoot: pick.register });
	const wall = tagRenderIdentity(new three.Mesh(new three.PlaneGeometry(3, 3), new three.MeshBasicMaterial()), 'wall', 'p9-wall');
	pick.setSource(scene);
	pick.registerLayout(wall);
	/** @param {number} x @param {number} y */
	const ray = (x, y) => ({
		origin: [(x + 0.5 - width / 2) * 0.01, (height / 2 - y - 0.5) * 0.01, 2],
		direction: [0, 0, -1],
	});
	/** @param {string} label @param {string} target @param {import("../../../src/lib/authoring/scene/scene-pick-source").SceneRenderedHit | null} hit */
	const expected = (label, target, hit) => {
		const actual = hit?.entityId ?? hit?.layoutId;
		if (actual !== target) throw new Error(`${label}: expected ${target}, saw ${actual}`);
		return actual;
	};
	try {
		representation.update([describeSceneArtwork(artwork)], images);
		const pending = expected('pending source', 'p9-wall', pick.pick(ray(20, 21), scene));
		await representation.idle();
		const witnesses = [
			expected('one-pixel hole', wall.userData.renderIdentity.id, pick.pick(ray(20, 20), scene)),
			expected('opaque neighbour', artwork.id, pick.pick(ray(20, 21), scene)),
			expected('one-pixel island', artwork.id, pick.pick(ray(30, 30), scene)),
			expected('clear island neighbour', 'p9-wall', pick.pick(ray(30, 31), scene)),
			expected('below half', 'p9-wall', pick.pick(ray(63.499, 63.5), scene)),
			expected('exact half', artwork.id, pick.pick(ray(63.5, 63.5), scene)),
			expected('above half', artwork.id, pick.pick(ray(63.501, 63.5), scene)),
			expected('cut image', 'p9-wall', pick.pick(ray(20, 21), scene, { hiddenAt: (/** @type {readonly number[]} */ _point, /** @type {import("three").Object3D} */ mesh) => mesh !== wall })),
			expected('placement sees through clear pixel', 'p9-wall', pick.pickVisibleFace(ray(20, 20), scene, (/** @type {import("../../../src/lib/authoring/scene/scene-pick-source").SceneRenderedHit} */ hit) => hit.layoutId === 'p9-wall')),
		];
		const trim = { center: [0.5, 0.5], size: [0.8, 0.8], angle: 0 };
		const framed = { ...artwork, frame: { style: 'thin', mat: false, color: 'ivory' } };
		representation.update([describeSceneArtwork(framed, trim)], images);
		// Invert the Trim mapping to aim at the same decoded source pixel.
		const trimRay = ray((20 + 0.5 - width / 2) / 0.8 + width / 2 - 0.5, (20 + 0.5 - height / 2) / 0.8 + height / 2 - 0.5);
		witnesses.push(expected('clear image over retained backing', artwork.id, pick.pick(trimRay, scene)));
		// Measure tile readbacks and recency without exposing production cache state.
		const bitmap = new Image();
		const url = URL.createObjectURL(blob);
		try {
			bitmap.src = url;
			await bitmap.decode();
		} finally {
			URL.revokeObjectURL(url);
		}
		const cache = createArtworkAlphaCache();
		const getImageData = CanvasRenderingContext2D.prototype.getImageData;
		const reads = { count: 0 };
		const readCount = () => reads.count;
		let failRead = false;
		/** @param {Parameters<typeof getImageData>} args */
		CanvasRenderingContext2D.prototype.getImageData = function (...args) {
			reads.count++;
			if (failRead) throw new Error('Readback unavailable');
			return getImageData.apply(this, args);
		};
		try {
			const sources = Array.from({ length: 40 }, () => cache.source(bitmap));
			const sample = (/** @type {(typeof sources)[number]} */ source) =>
				source.hit(20.5 / width, 1 - 20.5 / height);
			for (const entry of sources) if (sample(entry) !== 'clear') throw new Error('Decoded tile differs.');
			if (readCount() !== 40) throw new Error('Expected one tile per sampled source.');
			for (const entry of sources.slice(8)) sample(entry);
			if (readCount() !== 40) throw new Error('The 32 most recent tiles should remain live.');
			sample(sources[0]);
			if (readCount() !== 41) throw new Error('The oldest source tile should have been evicted.');
			failRead = true;
			const fault = cache.source(bitmap);
			if (sample(fault) !== 'picking-unavailable') throw new Error('Readback failure must be typed.');
			failRead = false;
			if (sample(fault) !== 'picking-unavailable' || readCount() !== 42)
				throw new Error('A terminal source must stay unavailable without further reads.');
			if (sample(cache.source(bitmap)) !== 'clear') throw new Error('Replacement must restore sampling.');
			for (const entry of sources) entry.release();
		} finally {
			CanvasRenderingContext2D.prototype.getImageData = getImageData;
			cache.dispose();
		}
		return { backend: host.dataset.backend, pending, witnesses, tileReads: readCount(), retainedTiles: 32 };
	} finally {
		representation.dispose();
		images.dispose();
		wall.geometry.dispose();
		wall.material.dispose();
	}
})();
