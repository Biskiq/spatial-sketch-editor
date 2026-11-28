#!/usr/bin/env node
/**
 * Offline, reversible material corrections for the D8c requalification.
 *
 *   node derive-variants.mjs extract <acquisition-root> <work-dir>
 *   node derive-variants.mjs build   <acquisition-root> <work-dir> <serve-root>
 *
 * Every variant starts from the retained `probe-stripped.glb` (P2: no baked
 * emission) and changes only the named material; sources are never modified and
 * nothing is written to git. `extract` writes the lantern glass textures for an
 * offline alpha merge (done with PIL in the work dir); `build` writes
 * `<serve-root>/<slug>/probe-<variant>.glb` plus `variants.json` (recipe + sha256),
 * and links the retained `probe-source.glb` / `probe-stripped.glb` beside them so
 * one `D8C_RETENTION=<serve-root>` serves every variant.
 */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRMaterialsTransmission } from '@gltf-transform/extensions';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, symlinkSync } from 'node:fs';
import { join, relative } from 'node:path';

const [mode, acquisition, work, serve] = process.argv.slice(2);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const read = (slug) => io.read(join(acquisition, slug, 'probe-stripped.glb'));
const material = (doc, name) => {
	const found = doc.getRoot().listMaterials().find((m) => m.getName() === name);
	if (!found) throw new Error(`no material ${name}`);
	return found;
};

if (mode === 'extract') {
	const doc = await read('lantern_chandelier_01');
	const glass = material(doc, 'lantern_chandelier_01_glass');
	writeFileSync(join(work, 'lantern_glass_diff.jpg'), glass.getBaseColorTexture().getImage());
	writeFileSync(
		join(work, 'lantern_glass_alpha.jpg'),
		glass.getExtension('KHR_materials_transmission').getTransmissionTexture().getImage()
	);
	console.log('extracted lantern glass diff + alpha');
	process.exit(0);
}

const recipes = [];
for (const slug of ['hanging_industrial_lamp', 'industrial_wall_sconce', 'lantern_chandelier_01', 'modern_ceiling_lamp_01']) {
	mkdirSync(join(serve, slug), { recursive: true });
	for (const name of ['probe-source.glb', 'probe-stripped.glb']) {
		const link = join(serve, slug, name);
		if (!existsSync(link)) symlinkSync(relative(join(serve, slug), join(acquisition, slug, name)), link);
	}
}
async function variant(slug, name, recipe, edit) {
	const doc = await read(slug);
	edit(doc);
	const dir = join(serve, slug);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `probe-${name}.glb`);
	await io.write(file, doc);
	recipes.push({ slug, variant: name, recipe, sha256: sha(file), base: sha(join(acquisition, slug, 'probe-stripped.glb')) });
	console.log(slug, name, recipe);
}

// Lantern glass: the authored `glass_alpha` mask is routed to transmission and
// tinted by a near-black opaque diffuse under BLEND. Route it to alpha instead.
for (const [name, file, recipe] of [
	['alpha', 'lantern_glass_rgba.png', 'glass: no transmission; base RGBA = diff RGB + glass_alpha as alpha; BLEND'],
	['alphainv', 'lantern_glass_rgba_inv.png', 'glass: no transmission; base RGBA = diff RGB + (1 − glass_alpha) as alpha; BLEND (sensitivity)'],
	// Source graph (lantern_chandelier_01_1k.blend): Transmission Weight =
	// Invert(fac 0.5417, glass_alpha sRGB→linear), added to a full Transparent BSDF.
	// Coverage α = 1 − T, i.e. 0.458 + 0.083·a_lin (bytes 117–125).
	['graph', 'lantern_glass_rgba_graph.png', 'glass: no transmission; base RGBA = diff RGB + α = 1 − [0.5417 + (1 − 2·0.5417)·lin(glass_alpha)] (source Blender graph); BLEND']
]) {
	await variant('lantern_chandelier_01', name, recipe, (doc) => {
		const glass = material(doc, 'lantern_chandelier_01_glass');
		glass.setExtension('KHR_materials_transmission', null);
		const texture = doc.createTexture(`lantern_glass_${name}`).setMimeType('image/png').setImage(readFileSync(join(work, file)));
		glass.setBaseColorTexture(texture).setAlphaMode('BLEND');
	});
}
// Diagnostic only (not a correction): transmission with the dark diffuse removed.
await variant('lantern_chandelier_01', 'transwhite', 'glass: transmission kept (glass_alpha map); base texture removed, base factor white (engine transmission diagnostic)', (doc) => {
	material(doc, 'lantern_chandelier_01_glass').setBaseColorTexture(null).setBaseColorFactor([1, 1, 1, 1]).setAlphaMode('OPAQUE');
});

// Modern Ceiling globe (`_glass`): authored opaque. Opal needs diffuse
// transmission, which r187 lacks; test the admitted specular-transmission path.
for (const [name, factor, roughness] of [
	['trans50', 0.5, null],
	['trans100', 1.0, null],
	['trans100r9', 1.0, 0.9]
]) {
	await variant('modern_ceiling_lamp_01', name, `globe: KHR_materials_transmission ${factor}${roughness === null ? ', authored roughness' : `, MR texture removed, metal 0, rough ${roughness}`}`, (doc) => {
		const globe = material(doc, 'modern_ceiling_lamp_01_glass');
		const extension = doc.createExtension(KHRMaterialsTransmission).createTransmission().setTransmissionFactor(factor);
		globe.setExtension('KHR_materials_transmission', extension);
		if (roughness !== null) globe.setMetallicRoughnessTexture(null).setMetallicFactor(0).setRoughnessFactor(roughness);
	});
}

// Diagnostic: the authored opaque globe with its MR map replaced by the sampled
// values over the globe's own UVs (metal 0.005, rough 0.274).
await variant('modern_ceiling_lamp_01', 'mrflat', 'globe: opaque; MR texture removed; metal 0.005, rough 0.274 (sampled means; diagnostic)', (doc) => {
	material(doc, 'modern_ceiling_lamp_01_glass').setMetallicRoughnessTexture(null).setMetallicFactor(0.005).setRoughnessFactor(0.274);
});

const manifest = join(serve, 'variants.json');
const previous = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : [];
const merged = [...previous.filter((p) => !recipes.some((r) => r.slug === p.slug && r.variant === p.variant)), ...recipes];
writeFileSync(manifest, JSON.stringify(merged, null, 2));
