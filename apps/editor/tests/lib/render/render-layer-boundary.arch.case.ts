/**
 * E6 — `render-layer-boundary`: the resource layer reads only what is above it.
 *
 * `renderer-refactor.md` §2 puts four layers under the authored units — render
 * descriptions (plain data), render resources (one owner per renderer),
 * retained representations (imperative `Object3D` graphs) and the renderer —
 * and fixes the dependency direction: each reads only the layer above.
 *
 * A reverse edge is invisible to every build and lane: a descriptor that imports
 * Three still works, and a store that imports the compiler still compiles. What
 * it destroys is the property the whole refactor exists for — that a descriptor
 * is portable data and a store cannot acquire an opinion about authored content.
 * So the direction is asserted here.
 *
 * Three routes, because a dependency can be written three ways:
 *
 * 1. **By name.** `material-descriptor.ts` has no imports; `material-store.ts`
 *    imports only Three and its descriptor; the texture store's module set is
 *    exact and named (its one pre-existing type-only edge is a stated exception).
 * 2. **By path.** Every specifier is resolved through the repository resolver
 *    (`resolveSpecifier`), so a relative or alias spelling that lands on a
 *    forbidden layer is the same edge as the `$lib/…` shorthand.
 * 3. **By indirection.** Every module's **import closure** (`importClosure`) —
 *    which follows `export * … from`, re-exported names and dynamic `import()` —
 *    must contain no forbidden file. A neutral barrel cannot carry a forbidden
 *    dependency past this test.
 *
 * Representations consume compiled output and stores: no authored-unit reader,
 * no codec, compiler, session, adapter or project-model truth.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	EDITOR_SRC,
	importClosure,
	parseModuleSpecifiers,
	relativeToRepo,
	resolveSpecifier
} from '../../helpers/import-closure';

const LIB = 'apps/editor/src/lib';
const DESCRIPTOR = `${LIB}/render/resources/material-descriptor.ts`;
const STORE = `${LIB}/render/resources/material-store.ts`;
const KEY = `${LIB}/render/resources/material-key.ts`;
const CRAFT_TSL = `${LIB}/render/resources/craft-surface-tsl.ts`;
/** The one TSL clip predicate: a render-layer graph both Canvases can share. */
const CLIP = `${LIB}/render/clip/slice-clip-mask.ts`;
/** The one sampled material helper the store delegates its node constructor to. */
const FINISH = `${LIB}/render/resources/finish-sampling.ts`;
const SOLID_WOOD_TSL = `${LIB}/render/resources/solid-wood-tsl.ts`;
const SOLID_WOOD_TSL_NOISE = `${LIB}/render/resources/solid-wood-tsl-noise.ts`;
const REFLECTION_STORE = `${LIB}/render/resources/reflection-store.ts`;
const REFLECTION_BINDER = `${LIB}/render/resources/reflection-material.ts`;
/** The store-delegated imported-material Treatment tuner. */
const TREATMENT = `${LIB}/render/resources/material-treatment.ts`;
/** The store-delegated pane recipe and its pure sheet mathematics. */
const THIN_PANE = `${LIB}/render/resources/thin-pane-material.ts`;
const SHEET = `${LIB}/render/optical/sheet-optics.ts`;
/** G3: the store-delegated optical-solid recipe and its plain medium record. */
const OPTICAL_SOLID = `${LIB}/render/resources/optical-solid-material.ts`;
/** The admitted exact sphere's raster graph (V1 analytic surface): Three and TSL only. */
const EXACT_SURFACE = `${LIB}/render/resources/exact-surface-material.ts`;
// Pure shape mathematics, shared with the ray consumers; its only import is a vector type.
const SURFACE_SHAPES = 'apps/editor/src/lib/render/optics/exact-surface.ts';
const VECTOR_TYPES = 'apps/editor/src/lib/render/atmosphere/types.ts';
/** Names only: what a surface is called in the captured world. */
const DRAWABLE_ID = 'apps/editor/src/lib/render/optics/drawable-id.ts';
const SOLID_MEDIUM = `${LIB}/render/optical/solid-medium.ts`;
const TEXTURE_STORE = `${LIB}/render/resources/texture-store.ts`;
const DESCRIPTION = `${LIB}/render/scene-render-description.ts`;
const REPRESENTATIONS = [
	`${LIB}/render/layout-wall-representation.ts`,
	`${LIB}/render/layout-object-representation.ts`,
	`${LIB}/render/layout-room-representation.ts`,
	// E7/R4: the retained primitive/Form representation.
	`${LIB}/render/scene-entity-representation.ts`,
	// E9/R5: its Artwork family handler.
	`${LIB}/render/scene-artwork-representation.ts`,
	// E8/R5: its model family handler.
	`${LIB}/render/scene-model-representation.ts`
];
/**
 * The one permitted `$lib/visitor` edge: three constant strings with no imports
 * of their own. The Wall and Room surfaces have always read the default colours
 * and the Wall unlit share from it; it is a value module, not a visitor host.
 */
const VISITOR_PRESENTATION = `${LIB}/visitor/room-presentation.ts`;

const REPRESENTATION_FILE = /(?:layout-(?:wall|object|room)|scene-entity|scene-artwork|scene-model)-representation\.ts$/;

/** A layer no resource module may reach, by resolved path. */
function forbiddenForStores(relative: string): boolean {
	return (
		relative.startsWith(`${LIB}/authoring/`) ||
		relative.startsWith('apps/editor/src/routes/') ||
		(relative.startsWith(`${LIB}/visitor/`) && relative !== VISITOR_PRESENTATION) ||
		REPRESENTATION_FILE.test(relative)
	);
}

/** Representations additionally may not read authored Scene truth. */
function forbiddenForRepresentations(relative: string): boolean {
	return forbiddenForStores(relative) || relative.startsWith('packages/project-model/');
}

/**
 * The permitted representation → representation edges: the Scene root owns its
 * Artwork (E9) and model (E8) family handlers. Nothing else may import a
 * representation.
 */
const SCENE_ROOT = `${LIB}/render/scene-entity-representation.ts`;
const SCENE_ARTWORK = `${LIB}/render/scene-artwork-representation.ts`;
const SCENE_MODEL = `${LIB}/render/scene-model-representation.ts`;
function forbiddenFor(file: string, relative: string): boolean {
	if (file === SCENE_ROOT && (relative === SCENE_ARTWORK || relative === SCENE_MODEL)) return false;
	return forbiddenForRepresentations(relative);
}

function absolute(relative: string): string {
	return path.join(EDITOR_SRC, relative.slice('apps/editor/src/'.length));
}

function importsOf(relative: string): string[] {
	return parseModuleSpecifiers(readFileSync(absolute(relative), 'utf8'));
}

/** The resolved repo-relative target of each specifier (`null` for an external). */
function resolvedImports(relative: string): { specifier: string; resolved: string | null }[] {
	const importer = absolute(relative);
	return importsOf(relative).map((specifier) => {
		const target = resolveSpecifier(importer, specifier);
		return { specifier, resolved: target === null ? null : relativeToRepo(target) };
	});
}

describe('render-layer-boundary: descriptors are plain, portable data', () => {
	it('the descriptor module imports nothing at all', () => {
		expect(importsOf(DESCRIPTOR)).toEqual([]);
	});

	it('the descriptor module names no Three or Svelte construct', () => {
		const code = readFileSync(absolute(DESCRIPTOR), 'utf8');
		expect(code).not.toMatch(/\bfrom ['"]three['"]/);
		expect(code).not.toMatch(/\bfrom ['"]svelte/);
		// No renderer object is constructed here at all (the only `new` is `Error`).
		expect(code).not.toMatch(
			/\bnew\s+(?:Mesh|Shadow|Line|Points|Group|Scene|Object3D|Color|Shape|Texture|Box|Sphere|Cylinder)\w*\s*\(/
		);
	});
});

describe('render-layer-boundary: stores read no authoring layer', () => {
	it('the material store imports only Three, its descriptor and the shared graphs and binding types', () => {
		expect(
			importsOf(STORE).filter(
				(specifier) =>
					specifier !== 'three' &&
					// The colour mask and the artwork shadow mask are TSL graphs.
					specifier !== 'three/tsl' &&
					specifier !== './material-descriptor' &&
					specifier !== './material-key' &&
					specifier !== './finish-sampling' &&
										specifier !== './reflection-material' &&
					specifier !== './material-treatment' &&
					specifier !== './thin-pane-material' &&
					specifier !== './optical-solid-material' &&
					specifier !== './exact-surface-material' &&
					specifier !== './reflection-store' &&
					specifier !== '../optics/drawable-id' &&
					specifier !== '$lib/render/clip/slice-clip-mask'
			)
		).toEqual([]);
	});

	it('the material store’s closure excludes World reflection policy and source realization', () => {
		expect([...importClosure([absolute(STORE)])].map(relativeToRepo).sort()).toEqual(
			[
				DESCRIPTOR,
				KEY,
				STORE,
				CRAFT_TSL,
				FINISH,
				SOLID_WOOD_TSL,
				SOLID_WOOD_TSL_NOISE,
				CLIP,
				REFLECTION_STORE,
				REFLECTION_BINDER,
				TREATMENT,
				THIN_PANE,
				SHEET,
				OPTICAL_SOLID,
				EXACT_SURFACE,
				SURFACE_SHAPES,
				VECTOR_TYPES,
				SOLID_MEDIUM,
				DRAWABLE_ID
			].sort()
		);
	});

	it('the texture store’s module set is exact and holds no content-layer edge', () => {
		expect(importsOf(TEXTURE_STORE).sort()).toEqual(
			[
				'@portfolio/layout-core/kernel',
				'$lib/types/materials',
				'three',
				'./image-encoding',
				'./image-load-failure',
				'./texture-variant'
			].sort()
		);
		// R2b replaced the one pre-existing exception: the store no longer reads the
		// resolved-look module to know what a variant source is.
		expect(importsOf(TEXTURE_STORE)).not.toContain('$lib/render/materials/scene-instance-material');
	});

	it('the Scene description is portable data: no Three and no store', () => {
		const imports = importsOf(DESCRIPTION);
		expect(imports).not.toContain('three');
		expect(imports.some((specifier) => /material-store|geometry-store/.test(specifier))).toBe(false);
		expect(imports).toContain('./resources/scene-render-item');
	});

	it('no store reaches a forbidden layer by name or by path', () => {
		for (const store of [STORE, TEXTURE_STORE]) {
			for (const { specifier, resolved } of resolvedImports(store)) {
				if (resolved === null) continue;
				expect(forbiddenForStores(resolved), `${store} → ${specifier} resolved to ${resolved}`).toBe(false);
			}
		}
	});
});

describe('render-layer-boundary: representations consume compiled output and stores', () => {
	for (const file of REPRESENTATIONS) {
		it(`${path.basename(file)} imports no authored-unit, compile, codec or session module`, () => {
			const offenders = resolvedImports(file)
				.filter(({ resolved }) => resolved !== null && forbiddenFor(file, resolved))
				.map(({ specifier, resolved }) => `${specifier} → ${resolved}`);
			expect(offenders).toEqual([]);
		});

		it(`${path.basename(file)} reaches no forbidden layer through its import closure`, () => {
			// Follows `export * … from` and re-exported names, so a local barrel
			// that forward-imports the compiler is the same failure as a direct one.
			// The root is its own closure member and is not a dependency of itself.
			const offenders = [...importClosure([absolute(file)])]
				.map(relativeToRepo)
				.filter((member) => member !== file)
				.filter((member) => forbiddenFor(file, member))
				.sort();
			expect(offenders).toEqual([]);
		});

		it(`${path.basename(file)} takes its materials from the store it is given`, () => {
			const code = readFileSync(absolute(file), 'utf8');
			expect(code).toMatch(/MaterialStore/);
			if (file === SCENE_ARTWORK) {
				expect(code).toMatch(/buildArtworkBody\([^;]+, store, geometry, ghost\)/);
				const body = readFileSync(absolute(`${LIB}/render/artwork/artwork-render-body.ts`), 'utf8');
				expect(body).toContain('store.acquire(');
				expect(body).not.toContain('createMaterialStore(');
			} else {
				expect(code).toContain('store.acquire(');
			}
			// A representation never creates a store of its own.
			expect(code).not.toContain('createMaterialStore(');
		});
	}
});

describe('render-layer-boundary: the mechanism catches renamed and indirect paths', () => {
	it('classifies a relative path by where it lands, not how it is written', () => {
		// `../authoring/…` from `lib/render/` is `lib/authoring/…`, whatever the spelling.
		const target = resolveSpecifier(absolute(REPRESENTATIONS[2]!), '../authoring/stage/stage-session');
		expect(target).not.toBeNull();
		expect(relativeToRepo(target!)).toBe(`${LIB}/authoring/stage/stage-session.ts`);
		expect(forbiddenForRepresentations(relativeToRepo(target!))).toBe(true);
		// The same file through the `$lib` alias is the same edge.
		const aliased = resolveSpecifier(absolute(REPRESENTATIONS[2]!), '$lib/authoring/stage/stage-session');
		expect(relativeToRepo(aliased!)).toBe(relativeToRepo(target!));
	});

	it('the closure follows re-exports, so a barrel cannot launder a dependency', () => {
		// A real chain: `ray.ts` re-exports a value from `stage-adapter-host.ts`,
		// which re-exports from `stage-facade.ts` and `camera-session.ts`.
		const closure = [...importClosure([absolute(`${LIB}/authoring/adapters/scene/shape/ray.ts`)])].map(relativeToRepo);
		for (const file of [
			`${LIB}/authoring/stage/stage-adapter-host.ts`,
			`${LIB}/authoring/stage/stage-facade.ts`,
			`${LIB}/authoring/stage/camera-session.ts`
		]) {
			expect(closure, file).toContain(file);
		}
		expect(closure.filter(forbiddenForStores)).not.toEqual([]);
	});

	it('keeps the permitted visitor exception and nothing else in the visitor layer', () => {
		expect(forbiddenForStores(VISITOR_PRESENTATION)).toBe(false);
		expect(forbiddenForStores(`${LIB}/visitor/VisitorLayoutShell.svelte`)).toBe(true);
		// The exception is exact: it does not open the rest of the folder.
		const closure = [...importClosure([absolute(REPRESENTATIONS[0]!)])]
			.map(relativeToRepo)
			.filter((file) => file.startsWith(`${LIB}/visitor/`));
		expect(closure).toEqual([VISITOR_PRESENTATION]);
	});
});
