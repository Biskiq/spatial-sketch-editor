/**
 * E6/R2a — `material-factory-boundary`: one place constructs a world material.
 *
 * `renderer-refactor.md` §2.4 makes `MaterialStore.acquire(descriptor)` the only
 * construction site for a world surface, and the T2 direction forbids any slice
 * from building one outside the shared factory. No build, type check or lane
 * report can see a second `new MeshStandardMaterial(...)` — the renderer draws it
 * happily — so the guarantee lives here.
 *
 * Three rules, all exact:
 *
 * 1. **The store constructs; nobody else does.** A `Mesh*Material`,
 *    `ShadowMaterial` or `T.Mesh*Material` constructor outside the store must
 *    appear in the allowlist below.
 * 2. **The allowlist is exact and shrink-only.** It fails when a new site
 *    appears *and* when a listed site disappears without its entry being removed,
 *    so moving a surface into the store always deletes its allowance. The two
 *    groups are the remaining RR-7 sites (each with the E packet that retires it)
 *    and editor ink, which is not a world surface and stays outside the store by
 *    design (§2.4).
 * 3. **The check binds names, not spellings.** A constructor is found through the
 *    module's own import edges (`moduleBindingEdges`, the TypeScript-AST reader
 *    the compile boundary already uses), so an aliased import
 *    (`import { MeshBasicMaterial as Surface }`) and a caller-qualified namespace
 *    (`import * as THREE from 'three'; new THREE.MeshBasicMaterial(...)`) are the
 *    same site as the plain spelling. A rewrite that only changed the identifier
 *    would otherwise walk straight through a text pattern.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EDITOR_SRC, listSourceFiles, moduleBindingEdges } from '../../helpers/import-closure';
import { withoutComments } from '../../helpers/render-boundary-scan';

/**
 * The exact remaining construction sites, by `apps/editor/src`-relative path.
 * Returns the count per file, so adding a second constructor to an allowlisted
 * file is a failure rather than a silent pass.
 */
const RR7_REMAINDER: Record<string, { count: number; owner: string }> = {
	// Empty: E10/R6 retired the last site, the light entity's unused hit proxy,
	// together with `EntityLight.svelte`.
};

/** Editor ink: Paper, the mat grid, selection and gizmos. Not a world surface (§2.4). */
const EDITOR_INK: Record<string, { count: number; owner: string }> = {
	'lib/authoring/stage/paper-marks.ts': { count: 3, owner: 'Paper ink' },
	'lib/authoring/stage/paper-scene.ts': { count: 3, owner: 'Paper scene' },
	'lib/authoring/stage/shell/StageCanvas.svelte': { count: 1, owner: 'mat ground overlay' },
	'lib/authoring/stage/shell/stage-mat-grid.ts': { count: 2, owner: 'mat grid node materials' },
	'lib/authoring/stage/shell/StageMatGround.svelte': { count: 2, owner: 'plate tint and mat shadow' },
	'lib/authoring/stage/shell/StageSelectionLayer.svelte': { count: 2, owner: 'selection ink' },
	'lib/authoring/stage/shell/StageRepairLayer.svelte': { count: 1, owner: 'repair amber hatch ink (T2.S8 U6)' },
	'lib/authoring/stage/shell/StageLiftLayer.svelte': { count: 1, owner: 'lift ink' },
	'lib/authoring/stage/shell/StageSliceLayer.svelte': { count: 6, owner: 'slice ink (SL1 plane/outline/ghost + SL2 drawn plane/depth/draft)' },
	'lib/authoring/stage/section/section-sheet-scene.ts': { count: 1, owner: 'Section vellum (SL3c)' },
	'lib/authoring/stage/cutaway/StageCutawayLayer.svelte': { count: 2, owner: 'cutaway ink (stub caps, seam faces)' },
	'lib/authoring/stage/shell/StageWallDevelopment.svelte': { count: 1, owner: 'development overlay' },
	'lib/authoring/stage/shell/StageRoomUnroll.svelte': { count: 1, owner: 'Room strip vellum' },
	'lib/authoring/stage/shell/StageCelestialDial.svelte': { count: 1, owner: 'Celestial Dial ink' },
	'lib/authoring/stage/shell/StageWallPin.svelte': { count: 1, owner: 'pin gizmo' },
};

/**
 * Renderer-owned optical pass variants never become World material leases.
 */
const CAPTURE_PASS: Record<string, { count: number; owner: string }> = {
	'lib/render/skylight/visibility-scene.ts': { count: 2, owner: 'LF5 depth and conservative coverage pass' },
	'lib/render/skylight/bounce-material.ts': { count: 1, owner: 'LF6 black capture for unqualified participants' },
	'lib/render/transport/overlay.ts': { count: 1, owner: 'G3 settled view-tile overlay' },
};

const STORE = 'lib/render/resources/material-store.ts';
/** The one sampled material builder; the store delegates the node constructor to it. */
const FINISH = 'lib/render/resources/finish-sampling.ts';
/**
 * The store-delegated pane recipe: the authored lit fallback and the optical
 * occurrence. Both are one recipe's responses, so both live in this module.
 */
const PANE_RECIPE: Record<string, { count: number; owner: string }> = {
	'lib/render/resources/thin-pane-material.ts': {
		count: 2,
		owner: 'Material recipe · G2 qualified thin pane'
	},
	'lib/render/resources/optical-solid-material.ts': {
		count: 2,
		owner: 'Material recipe · G3 qualified optical solid and refused-solid fallback'
	}
};
/** The navigation recipe's alternative material for a bound exit-table occurrence. */
const NAVIGATION_RECIPE: Record<string, { count: number; owner: string }> = {
	'lib/render/resources/solid-navigation-material.ts': {
		count: 1,
		owner: 'Material recipe · G3 navigation exit-table material'
	}
};

/** A class name that constructs a world surface: `Mesh*Material` or `ShadowMaterial`. */
const MATERIAL_CLASS = /^(?:Mesh|Shadow)[A-Za-z]*Material$/;

type MaterialBindings = {
	/** Local names bound to a material class by a named import, aliased or not. */
	readonly constructors: readonly string[];
	/** Local names bound to a whole module, so `<name>.Mesh*Material` is a site. */
	readonly namespaces: readonly string[];
	/** Identifiers that name the Threlte component namespace, so `<name>.Mesh*Material` is a site. */
	readonly components: readonly string[];
};

function escapeName(name: string): string {
	return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The names a module can construct a material through, read from its own import
 * edges rather than from a spelling. Every local name is discovered, so renaming
 * an import cannot hide a site.
 */
export function materialBindings(file: string, source: string): MaterialBindings {
	const constructors = new Set<string>();
	const namespaces = new Set<string>();
	// The Threlte components are bound as the named import `T`; its alias is the
	// same binding, so markup through the alias is the same site.
	const components = new Set<string>(['T']);
	for (const edge of moduleBindingEdges(file, source)) {
		if (edge.kind === 'import-named') {
			if (edge.typeOnly) continue;
			if (MATERIAL_CLASS.test(edge.imported)) constructors.add(edge.local);
			if (edge.imported === 'T') components.add(edge.local);
		} else if (edge.kind === 'import-namespace' && !edge.typeOnly) {
			namespaces.add(edge.local);
		}
	}
	return { constructors: [...constructors].sort(), namespaces: [...namespaces].sort(), components: [...components].sort() };
}

/**
 * Every distinct constructor site in one module, counted by **character offset**.
 *
 * The patterns deliberately overlap — `new MeshBasicMaterial(` is both the plain
 * spelling and the `MeshBasicMaterial` binding — so offsets are deduplicated and
 * one source site is always one count. That is what keeps the allowlist numbers
 * below stable across the three detection routes.
 */
export function constructorSites(file: string, source: string): number {
	const code = withoutComments(source);
	const { constructors, namespaces, components } = materialBindings(file, source);
	const offsets = new Set<number>();
	const collect = (pattern: RegExp): void => {
		for (const match of code.matchAll(pattern)) offsets.add(match.index);
	};
	// The plain spelling, and markup through the literal `T` namespace.
	collect(/\bnew\s+(?:Mesh|Shadow)[A-Za-z]*Material\s*\(/g);
	collect(/<T\.(?:Mesh|Shadow)[A-Za-z]*Material\b/g);
	// An aliased class binding: `import { MeshBasicMaterial as Surface }`, then `new Surface(`.
	for (const name of constructors) collect(new RegExp(`\\bnew\\s+${escapeName(name)}\\s*\\(`, 'g'));
	// A caller-qualified namespace: `import * as THREE from 'three'`, then `new THREE.MeshBasicMaterial(`.
	for (const name of namespaces) {
		collect(new RegExp(`\\bnew\\s+${escapeName(name)}\\s*\\.\\s*(?:Mesh|Shadow)[A-Za-z]*Material\\s*\\(`, 'g'));
	}
	// The same for markup through an aliased Threlte components binding.
	for (const name of components) {
		collect(new RegExp(`<${escapeName(name)}\\.(?:Mesh|Shadow)[A-Za-z]*Material\\b`, 'g'));
	}
	return offsets.size;
}

function sourceFiles(): { absolute: string; file: string; code: string }[] {
	return listSourceFiles(EDITOR_SRC)
		.filter((file) => /\.(ts|svelte)$/.test(file) && !/\.test\./.test(path.basename(file)))
		.map((absolute) => ({
			absolute,
			file: path.relative(EDITOR_SRC, absolute).split(path.sep).join('/'),
			code: readFileSync(absolute, 'utf8')
		}));
}

function constructionSites(): Record<string, number> {
	const found: Record<string, number> = {};
	for (const { absolute, file, code } of sourceFiles()) {
		const count = constructorSites(absolute, code);
		if (count > 0) found[file] = count;
	}
	return found;
}

describe('material-factory-boundary: one factory for world materials', () => {
	it('constructs a world material only in the store', () => {
		const allowlist = new Set([STORE, FINISH, ...Object.keys(RR7_REMAINDER), ...Object.keys(CAPTURE_PASS), ...Object.keys(EDITOR_INK), ...Object.keys(PANE_RECIPE), ...Object.keys(NAVIGATION_RECIPE)]);
		const offenders = Object.keys(constructionSites()).filter((file) => !allowlist.has(file)).sort();
		expect(offenders).toEqual([]);
	});

	it('keeps the allowlist exact: a new site fails, and so does a stale entry', () => {
		const actual = constructionSites();
		// Standard, basic, Lambert, shadow and the imported clone: the artwork alpha
		// exception is a shadow-pass node on its surface, not a depth/distance pair.
		const expected: Record<string, number> = { [STORE]: 4, [FINISH]: 2 };
		for (const [file, entry] of Object.entries({ ...RR7_REMAINDER, ...CAPTURE_PASS, ...EDITOR_INK, ...PANE_RECIPE, ...NAVIGATION_RECIPE })) expected[file] = entry.count;
		expect(actual).toEqual(expected);
	});

	it('names an owning packet for every remaining world-material site', () => {
		for (const [file, entry] of Object.entries(RR7_REMAINDER)) {
			expect(entry.owner, file).toMatch(/^E(7|8|9|10)\//);
		}
		// The three Layout surfaces R2a moved are gone from the list entirely.
		expect(RR7_REMAINDER).not.toHaveProperty('lib/render/layout/wall-material-factory.ts');
		// E7/R2b retired the Scene look, the museum surface and the fallback body.
		expect(RR7_REMAINDER).not.toHaveProperty('lib/museum/materials/SceneInstanceMaterial.svelte');
		expect(RR7_REMAINDER).not.toHaveProperty('lib/render/materials/CatalogueMaterial.svelte');
		expect(RR7_REMAINDER).not.toHaveProperty('lib/museum/assets/FallbackMaterial.svelte');
		// E8/R5 retired the per-entity model host and its bounds-helper exception.
		expect(EDITOR_INK).not.toHaveProperty('lib/museum/assets/AssetModel.svelte');
		expect(RR7_REMAINDER).not.toHaveProperty('lib/render/layout-wall-representation.ts');
		expect(RR7_REMAINDER).not.toHaveProperty('lib/render/layout-object-representation.ts');
		expect(RR7_REMAINDER).not.toHaveProperty('lib/render/layout-room-representation.ts');
		expect(RR7_REMAINDER).not.toHaveProperty('lib/visitor/VisitorLayoutShell.svelte');
		// E9/R5 + R2c retired artwork, the environment grounds and the plinth.
		expect(RR7_REMAINDER).not.toHaveProperty('lib/museum/entities/EntityArtwork.svelte');
		expect(RR7_REMAINDER).not.toHaveProperty('lib/render/layout/GroundPlinth.svelte');
		expect(RR7_REMAINDER).not.toHaveProperty('lib/render/WorldEnvironment.svelte');
		expect(RR7_REMAINDER).not.toHaveProperty('lib/visitor/VisitorPreviewSurface.svelte');
		// E10/R6 retired the light proxy: no world site is left; everything else is editor ink.
		expect(RR7_REMAINDER).not.toHaveProperty('lib/museum/entities/EntityLight.svelte');
		expect(Object.keys(RR7_REMAINDER)).toEqual([]);
	});

	it('the Artwork handler and the world grounds acquire instead of constructing', () => {
		for (const file of [
			'lib/render/scene-artwork-representation.ts',
			'lib/render/artwork/artwork-render-body.ts',
			'lib/render/resources/StoreMaterial.svelte',
			'lib/render/WorldEnvironment.svelte',
			'lib/render/layout/GroundPlinth.svelte',
			'lib/visitor/VisitorPreviewSurface.svelte'
		]) {
			const absolutePath = path.join(EDITOR_SRC, file);
			expect(constructorSites(absolutePath, readFileSync(absolutePath, 'utf8')), file).toBe(0);
		}
		const handler = withoutComments(
			readFileSync(path.join(EDITOR_SRC, 'lib/render/artwork/artwork-render-body.ts'), 'utf8')
		);
		expect(handler).toContain('store.acquire(');
		for (const file of [
			'lib/render/WorldEnvironment.svelte',
			'lib/render/layout/GroundPlinth.svelte',
			'lib/visitor/VisitorPreviewSurface.svelte'
		]) {
			expect(readFileSync(path.join(EDITOR_SRC, file), 'utf8'), file).toContain('<StoreMaterial');
		}
	});

	it('the Layout representations acquire instead of constructing', () => {
		for (const file of [
			'lib/render/layout-wall-representation.ts',
			'lib/render/layout-object-representation.ts',
			'lib/render/layout-room-representation.ts'
		]) {
			const absolutePath = path.join(EDITOR_SRC, file);
			const code = withoutComments(readFileSync(absolutePath, 'utf8'));
			expect(code, file).toContain('store.acquire(');
			// The binding-aware count, so an aliased constructor is not a blind spot here either.
			expect(constructorSites(absolutePath, code), file).toBe(0);
		}
	});

	it('the Canvas owns the one store and the shell leases from it', () => {
		// E7 moved ownership up to the Canvas host: Scene entities are a sibling of
		// the Layout shell, so both families must lease from the same store.
		for (const host of [
			'lib/authoring/stage/shell/StageCanvas.svelte',
			'lib/visitor/VisitorPreviewSurface.svelte'
		]) {
			const code = withoutComments(readFileSync(path.join(EDITOR_SRC, host), 'utf8'));
			// Exactly one provider per Canvas, and the host never constructs a store of
			// its own: ownership is the Canvas's, wherever the options come from.
			expect(code.match(/provideRenderResources\(/g)?.length, host).toBe(1);
			expect(code, host).not.toContain('createMaterialStore');
			expect(code, host).toMatch(/resources\.dispose\(\)/);
		}
		// The Stage opts into spatial skylight on its existing provider. The store
		// holds the Stage's exact Slice plane and mask references, so a cut only
		// writes uniforms.
		const stage = withoutComments(
			readFileSync(path.join(EDITOR_SRC, 'lib/authoring/stage/shell/StageCanvas.svelte'), 'utf8')
		);
		expect(stage).toMatch(
			/provideRenderResources\(\{\s*spatialSkylight: true,\s*clippingPlanes: stageClip\.planes as Plane\[\],\s*clipMasks: \(cutaway\) => stageClip\.clipMasks\(cutaway\)\s*\}\)/
		);
		// The clip is created **before** the resources, so the store is born with it.
		expect(stage.indexOf('setStageClip(createStageClip())')).toBeLessThan(
			stage.indexOf('provideRenderResources(')
		);
		// The Preview Canvas opts into the same skylight for the as-built world.
		const preview = withoutComments(
			readFileSync(path.join(EDITOR_SRC, 'lib/visitor/VisitorPreviewSurface.svelte'), 'utf8')
		);
		expect(preview).toMatch(/provideRenderResources\(\{\s*spatialSkylight: true\s*\}\)/);
		const shell = withoutComments(readFileSync(path.join(EDITOR_SRC, 'lib/visitor/VisitorLayoutShell.svelte'), 'utf8'));
		expect(shell).toContain('useRenderResources()');
		expect(shell).not.toContain('createMaterialStore');
		expect(shell).toMatch(
			/createWallRepresentation\(\s*materials,\s*untrack\(\(\) => treatment\),\s*untrack\(\(\) => scene\),\s*untrack\(\(\) => textureScope\),\s*\(\) => invalidate\(\),\s*resolveSurfaceLook,\s*viewGeneration(?:,\s*\(outcome\) => onFinishOutcome\?\.\(outcome\))?,\s*reflections\?\.forSurface\s*\)/
		);
		expect(shell).toContain('createObjectRepresentation(materials, resources.geometry)');
		expect(shell).toMatch(
			/createRoomRepresentation\(\s*materials,\s*untrack\(\(\) => treatment\),\s*untrack\(\(\) => scene\),\s*untrack\(\(\) => textureScope\),\s*\(\) => invalidate\(\),\s*resolveSurfaceLook,\s*viewGeneration(?:,\s*\(outcome\) => onFinishOutcome\?\.\(outcome\))?,\s*reflections\?\.forSurface\s*\)/
		);
		// The representations release their leases; the Canvas frees what is left.
		expect(shell).not.toMatch(/materials\.dispose\(\)/);
	});
});

describe('material-factory-boundary: the sampled finish helper', () => {
	it('is the only added constructor site and the store delegates to it', () => {
		const code = withoutComments(readFileSync(path.join(EDITOR_SRC, FINISH), 'utf8'));
		expect(code).toContain('new MeshStandardNodeMaterial(');
		expect(code).toContain('new MeshBasicNodeMaterial(');
		expect(constructorSites(path.join(EDITOR_SRC, FINISH), code)).toBe(2);
		expect(withoutComments(readFileSync(path.join(EDITOR_SRC, STORE), 'utf8'))).toContain(
			'createFinishMaterial('
		);
	});
});

describe('material-factory-boundary: aliases and namespaces are the same site', () => {
	/** A synthetic module in the shape the parser expects; `file` decides TS vs Svelte. */
	const module = (source: string, file = 'synthetic.ts'): number => constructorSites(file, source);

	it('finds a plain constructor', () => {
		expect(module(`import { MeshBasicMaterial } from 'three';\nconst m = new MeshBasicMaterial({ color: 0xff2fd4 });`)).toBe(1);
	});

	it('finds an aliased constructor', () => {
		const aliased = `import { MeshStandardMaterial as Surface } from 'three';\nconst m = new Surface({ color: 0xffffff });`;
		expect(module(aliased)).toBe(1);
		// The binding is read from the import edge, not from the spelling.
		expect(materialBindings('synthetic.ts', aliased).constructors).toEqual(['Surface']);
	});

	it('counts an aliased site once, not twice, when it also matches the plain pattern', () => {
		expect(module(`import { MeshBasicMaterial } from 'three';\nconst m = new MeshBasicMaterial();`)).toBe(1);
	});

	it('finds a namespace-qualified constructor, aliased namespace or not', () => {
		expect(module(`import * as THREE from 'three';\nconst m = new THREE.MeshBasicMaterial();`)).toBe(1);
		const aliasedNamespace = `import * as Drei from 'three';\nconst m = new Drei.ShadowMaterial({ opacity: 0.3 });`;
		expect(module(aliasedNamespace)).toBe(1);
		expect(materialBindings('synthetic.ts', aliasedNamespace).namespaces).toEqual(['Drei']);
	});

	it('finds both sites when a module uses an alias and a namespace', () => {
		expect(
			module(
				`import { MeshBasicMaterial as Surface } from 'three';\nimport * as THREE from 'three';\nconst a = new Surface();\nconst b = new THREE.MeshStandardMaterial({});`
			)
		).toBe(2);
	});

	it('finds aliased Threlte markup', () => {
		const markup = `<script lang="ts">\n\timport { T as Threlte } from '@threlte/core';\n</script>\n<Threlte.MeshStandardMaterial color="#fff" />`;
		expect(module(markup, 'Synthetic.svelte')).toBe(1);
	});

	it('ignores a type-only material import, which constructs nothing', () => {
		expect(module(`import type { MeshBasicMaterial } from 'three';\nconst m: MeshBasicMaterial | null = null;`)).toBe(0);
	});

	it('ignores a commented-out constructor', () => {
		expect(module(`import { MeshBasicMaterial } from 'three';\n// const m = new MeshBasicMaterial();\nconst n = 1;`)).toBe(0);
	});
});
