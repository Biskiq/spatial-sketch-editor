/** WS8 · what every GPU view kernel can read; \`view-pack.ts\` fills it. */
export const BINDINGS_WGSL = /* wgsl */ `
struct Uniforms {
	entries: u32, triangles: u32, normals: u32, sobol: u32,
	lights: u32, far: u32, near: u32, skyTable: u32,
	skyImage: u32, skyWidth: u32, skyHeight: u32, closure: u32,
	width: u32, height: u32, block: u32, seed: u32,
	eye: vec4f, forward: vec4f, right: vec4f, up: vec4f,
	eyeStack: array<vec4u, 2>,
	eyeMedia: u32, first: u32, count: u32, sample: u32,
	/** Caustic light: cells of each patch, receivers under glass; its light in \`patchLight\`. */
	places: u32, under: u32, underCount: u32, solved: u32,
	cells: u32, bands: u32, spectrum: u32, suns: u32,
	sunCount: u32, groups: u32, groupCount: u32, nodes: u32,
	eyeSeed: u32,
	/** Aims: trees over the lit patches, lists of the patches, patches to aim at and panes. */
	tree: u32, causticTree: u32, leaves: u32,
	causticLists: u32, targets: u32, panes: u32, paneCount: u32,
	aimed: u32,
	/** How many patches in a row share a list, as a power of two. */
	sharing: u32,
	patchCount: u32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> geometry: array<vec4u>;
@group(0) @binding(2) var<storage, read> world: array<vec4f>;
@group(0) @binding(3) var<storage, read> patches: array<vec4u>;
@group(0) @binding(4) var<storage, read> patchLight: array<vec4f>;
@group(0) @binding(8) var<storage, read> sources: array<vec4f>;
`;
