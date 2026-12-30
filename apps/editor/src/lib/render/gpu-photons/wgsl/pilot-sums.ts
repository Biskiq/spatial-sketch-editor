/**
 * G4 · the pilots of a plan, traced and added up on the GPU.
 *
 * `tracePilots` walks the roots that `tracePhotonsResident` walks, and writes the light of each down
 * where it landed: the rows of one root lie side by side, so what a root brought to a region is known
 * without sorting. The other kernels add those rows up as the planner asks: by caster and aim, by the
 * cells that a split would make, and by the regions whose noise the plan is made for.
 *
 * Sums are 64-bit integers beside the brightest root of what is added up, which is found first: many
 * casters, cells and regions are so dim that their squares would be nothing beside the brightest root
 * of the light. Each share is rounded to the nearest unit, so a sum does not depend on the order in
 * which rows landed, and is off by half a unit a root at most.
 *
 * Where only a part of the World has changed, `keepRows` takes over the roots of an earlier solve that
 * passed nowhere near it, and `tracePilots` walks the others.
 */
import { FOLDED, PLACE } from '../../gpu-view/folding';
import { RESIDENT_PHOTON_PROGRAM } from './resident-photons';

/** Words of a row of light: where, whose, how much. */
export const PILOT_ROW_WORDS = 12;
/** Words before the heads of the lights; the first counts the rows of all. */
export const PILOT_HEAD_BASE = 4;
/** Of each light: the roots that were taken over and their rays, then two spare. */
export const PILOT_HEAD_WORDS = 4;
/** Then of each aim its roots and their rays. */
export const PILOT_AIM_WORDS = 2;
/** Bits of a value beside the brightest root. 2^15 roots of them stay exact in a double as well. */
export const PILOT_BITS = 38;
/** Of a root that is kept: what it passed, its first row, how many it has, and its aim and rays. */
export const PILOT_ROOT_WORDS = 5;
export const PILOT_ROOT_KEPT = 0x100;
export const NO_NODE = 0xffffffff;

export const PILOT_TRACE_PROGRAM = `${RESIDENT_PHOTON_PROGRAM}
/**
 * \`accumLeaf\` holds the heads, \`accumU\` the roots that may be kept, \`metaOut\` the roots that are left to the CPU, \`notesOut\` the rows.
 * \`noteOffset\` is the head of the light, \`noteStride\` the room for rows and \`writeNotes\` the light.
 */
@compute @workgroup_size(64) fn tracePilots(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.count) { return; }
	let slot = ${PILOT_ROOT_WORDS}u * (u.slotFrom + u.first + g.x);
	// Taken over from an earlier solve.
	if (atomicLoad(&accumU[slot + 3u]) != 0u) { return; }
	walkRoot(u.first + g.x);
	if (undecided) {
		let from_ = u.writeNotes * u.metaStride;
		let idx = atomicAdd(&metaOut[from_], 1u);
		if (idx < u.maxUndecided) {
			atomicStore(&metaOut[from_ + 1u + idx], (u.replicateIdx << 16u) | (root & 0xffffu));
		}
		return;
	}
	let aim = u.noteOffset + ${PILOT_HEAD_WORDS}u + ${PILOT_AIM_WORDS}u * aimedBox;
	atomicAdd(&accumLeaf[aim], 1u);
	atomicAdd(&accumLeaf[aim + 1u], queries);
	var lit = 0u;
	for (var di = 0u; di < pendingCount; di++) {
		let rgb = abs(shownOf(pending[di]));
		let score = rgb.x + rgb.y + rgb.z;
		// What is not charted has no place in a plan.
		if (pending[di].charted == 0u || !(score > 0.)) { pending[di].lanes = 0u; continue; }
		lit++;
	}
	var from_ = 0u;
	if (lit > 0u) {
		from_ = atomicAdd(&accumLeaf[0], lit);
		if (from_ + lit > u.noteStride) { return; }
	}
	if (queries < 65536u && lit < 256u) {
		atomicStore(&accumU[slot], note.x);
		atomicStore(&accumU[slot + 1u], note.y);
		atomicStore(&accumU[slot + 2u], from_);
		atomicStore(&accumU[slot + 3u], ${PILOT_ROOT_KEPT}u | lit);
		atomicStore(&accumU[slot + 4u], (aimedBox << 16u) | queries);
	}
	let met = select(0xffffu, caster, caster < u.casterCount);
	var place = 0u;
	for (var di = 0u; di < pendingCount; di++) {
		let dep = pending[di];
		if (dep.lanes == 0u) { continue; }
		let rgb = abs(shownOf(dep));
		let noise = dot(rgb, rgb) / max(1e-12, launch[u.leafMetaRow + 2u * dep.leafIdx].w);
		let row = 3u * (from_ + place);
		notesOut[row] = vec4u(dep.leafIdx, u.replicateIdx, place | (lit << 8u) | (met << 16u), u.writeNotes);
		notesOut[row + 1u] = vec4u(bitcast<vec2u>(dep.chart), bitcast<u32>(rgb.x + rgb.y + rgb.z), aimedBox);
		notesOut[row + 2u] = vec4u(bitcast<vec3u>(rgb), bitcast<u32>(noise));
		place++;
	}
}
`;

/** Words of the uniforms of the kernels that add rows up. */
export const PILOT_SUM_UNIFORM_WORDS = 12;
/** Of a caster in one replicate: roots, their light, its square, and the brightest. Of an aim: noise, and the noisiest row. */
export const PILOT_CASTER_WORDS = 6;
export const PILOT_NOISE_WORDS = 3;
/** Of a node, a light, a half and one of its four children or itself: the light of its roots and its square. */
export const PILOT_MOMENT_WORDS = 4;
export const PILOT_NODE_WORDS = 8;
/** Of a node and a light that lit it: which they are, the brightest root, and the sums of both halves. */
export const PILOT_PAIR_WORDS = 2 + 5 * PILOT_MOMENT_WORDS;
/** Of a region: its roots, luminance and three channels, the squares of the four, and its brightest root. */
export const PILOT_REGION_WORDS = 18;
/** Its number, light and roots, the eight sums, and the exponent that they are beside. */
export const PILOT_PACKED_WORDS = 11;
/** A cell that was split, in \`tree\`: the rest says where its four children are. */
export const SPLIT_CELL = 0x80000000;
export const LOST_CELL = 0x7fffffff;
/** A region that holds a cell in part, in \`lists\`. */
export const BOXED_REGION = 0x80000000;

export const PILOT_SUM_PROGRAM = /* wgsl */ `
struct Uniforms {
	rows: u32, lights: u32, light: u32, leaves: u32,
	replicates: u32, casters: u32, level: u32, room: u32,
	floorM: f32, items: u32, aims: u32,
	/** 0 finds the brightest roots, 1 adds beside them. */
	adding: u32,
}
struct Row {
	leaf: u32, replicate: u32, named: u32, light: u32,
	at_: vec2f, score: f32, aim: u32,
	rgb: vec3f, noise: f32,
}
struct Node { leaf: u32, parent: u32, child: u32, level: u32, box: vec4f }
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> rows: array<Row>;
@group(0) @binding(3) var<storage, read_write> sums: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> nodes: array<Node>;
@group(0) @binding(5) var<storage, read_write> made: array<atomic<u32>>;
/** The node of every row, or its cell once these are settled. */
@group(0) @binding(6) var<storage, read_write> placeOf: array<u32>;
@group(0) @binding(7) var<storage, read_write> keyOf: array<u32>;
@group(0) @binding(8) var<storage, read_write> nodeOf: array<u32>;
/** Of each cell its bounds, then its longest way down. */
@group(0) @binding(9) var<storage, read> cells: array<vec4f>;
@group(0) @binding(10) var<storage, read_write> settled: array<f32>;
@group(0) @binding(11) var<storage, read> tree: array<u32>;
@group(0) @binding(12) var<storage, read> lists: array<u32>;
@group(0) @binding(13) var<storage, read> boxes: array<vec4f>;
@group(0) @binding(14) var<storage, read_write> packed: array<u32>;

const NONE = ${NO_NODE}u;

/** Adds a share of the greatest value, to the nearest unit. */
fn add(at: u32, share: f32) {
	let whole = round(min(share, 1.) * ${2 ** PILOT_BITS}.);
	let high = floor(whole / 4294967296.);
	let lo = u32(whole - high * 4294967296.);
	let hi = u32(high);
	if ((lo | hi) == 0u) { return; }
	let before = atomicAdd(&sums[at], lo);
	atomicAdd(&sums[at + 1u], hi + select(0u, 1u, before + lo < before));
}
/** The exponent of the power of two above a positive value, from its bits. */
fn above(bits: u32) -> i32 { return i32(bits >> 23u) - 126; }
fn placeIn(row: Row) -> u32 { return row.named & 0xffu; }
fn countOf(row: Row) -> u32 { return (row.named >> 8u) & 0xffu; }

/** What each light brought by way of each caster, and how much noise each of its aims left. */
@compute @workgroup_size(64) fn tally(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.rows) { return; }
	let row = rows[i];
	let byCaster = u.casters * u.replicates * ${PILOT_CASTER_WORDS}u;
	let own = row.light * (byCaster + ${PILOT_NOISE_WORDS}u * u.aims);
	let aim = own + byCaster + ${PILOT_NOISE_WORDS}u * row.aim;
	if (u.adding == 0u) { atomicMax(&sums[aim + 2u], bitcast<u32>(row.noise)); }
	else { add(aim, ldexp(row.noise, -above(atomicLoad(&sums[aim + 2u])))); }
	if (placeIn(row) != 0u) { return; }
	let caster = row.named >> 16u;
	if (caster >= u.casters) { return; }
	var total = 0.;
	for (var j = i; j < i + countOf(row); j++) { total += rows[j].score; }
	let at_ = own + (caster * u.replicates + row.replicate) * ${PILOT_CASTER_WORDS}u;
	if (u.adding == 0u) { atomicMax(&sums[at_ + 5u], bitcast<u32>(total)); return; }
	let share = ldexp(total, -above(atomicLoad(&sums[at_ + 5u])));
	atomicAdd(&sums[at_], 1u);
	add(at_ + 1u, share);
	add(at_ + 3u, share * share);
}

/** The light of every cell in each replicate, beside the brightest row of the cell. */
@compute @workgroup_size(64) fn addCells(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.rows) { return; }
	let row = rows[i];
	let peak = 2u * u.leaves * u.replicates + row.leaf;
	if (u.adding == 0u) { atomicMax(&sums[peak], bitcast<u32>(row.score)); return; }
	add(2u * (row.leaf * u.replicates + row.replicate), ldexp(row.score, -above(atomicLoad(&sums[peak]))));
}

fn childOf(box: vec4f, at_: vec2f) -> u32 {
	let middle = 0.5 * (box.xy + box.zw);
	return select(0u, 1u, at_.x >= middle.x) + select(0u, 2u, at_.y >= middle.y);
}
/** Counts the rows of what may be a node: a cell first, then the children of every node. */
@compute @workgroup_size(64) fn countRows(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.rows) { return; }
	let row = rows[i];
	var key = row.leaf;
	if (u.level > 0u) {
		let node = placeOf[i];
		key = NONE;
		if (node != NONE) { key = 4u * node + childOf(nodes[node].box, row.at_); }
	}
	keyOf[i] = key;
	if (key != NONE) { atomicAdd(&sums[2u * (key * u.lights + row.light) + (row.replicate & 1u)], 1u); }
}
/** Makes a node of each that has enough rows of one light in both halves, and may still be split. */
@compute @workgroup_size(64) fn makeNodes(${FOLDED}) {
	let key = ${PLACE};
	if (key >= u.items) { return; }
	nodeOf[key] = NONE;
	var enough = false;
	for (var light = 0u; light < u.lights; light++) {
		let at_ = 2u * (key * u.lights + light);
		enough = enough || (atomicLoad(&sums[at_]) >= 4u && atomicLoad(&sums[at_ + 1u]) >= 4u);
	}
	if (!enough) { return; }
	var leaf = key;
	var parent = NONE;
	var child = 0u;
	var box = vec4f(0.);
	if (u.level > 0u) {
		parent = key >> 2u;
		child = key & 3u;
		let above = nodes[parent];
		leaf = above.leaf;
		let middle = 0.5 * (above.box.xy + above.box.zw);
		let high = vec2<bool>((child & 1u) != 0u, (child & 2u) != 0u);
		box = vec4f(select(above.box.xy, middle, high), select(middle, above.box.zw, high));
	} else { box = cells[2u * leaf]; }
	let size = box.zw - box.xy;
	if (f32(u.level) >= cells[2u * leaf + 1u].x || max(size.x, size.y) < 2. * u.floorM * (1. - 1e-6)) { return; }
	let id = atomicAdd(&made[0], 1u);
	if (id >= u.room) { return; }
	nodes[id] = Node(leaf, parent, child, u.level, box);
	nodeOf[key] = id;
}
@compute @workgroup_size(64) fn takeNodes(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.rows) { return; }
	let key = keyOf[i];
	placeOf[i] = NONE;
	if (key != NONE) { placeOf[i] = nodeOf[key]; }
}
/** What each root brought to a node and to its children, once for the root. */
@compute @workgroup_size(64) fn addNodes(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.rows) { return; }
	let node = placeOf[i];
	if (node == NONE) { return; }
	let row = rows[i];
	let first = i - placeIn(row);
	for (var j = first; j < i; j++) { if (placeOf[j] == node) { return; } }
	var own: array<f32, 5>;
	for (var j = i; j < first + countOf(row); j++) {
		if (placeOf[j] != node) { continue; }
		let k = childOf(nodes[node].box, rows[j].at_);
		own[k] += rows[j].score;
		own[4] += rows[j].score;
	}
	let peak = ${10 * PILOT_MOMENT_WORDS}u * u.room * u.lights + node * u.lights + row.light;
	if (u.adding == 0u) { atomicMax(&sums[peak], bitcast<u32>(own[4])); return; }
	let unit = above(atomicLoad(&sums[peak]));
	let from_ = ${PILOT_MOMENT_WORDS}u * 5u * (2u * (node * u.lights + row.light) + (row.replicate & 1u));
	for (var k = 0u; k < 5u; k++) {
		let share = ldexp(own[k], -unit);
		if (share == 0.) { continue; }
		add(from_ + ${PILOT_MOMENT_WORDS}u * k, share);
		add(from_ + ${PILOT_MOMENT_WORDS}u * k + 2u, share * share);
	}
}
/** The nodes that a light lit, one after another. */
@compute @workgroup_size(64) fn packNodes(${FOLDED}) {
	let idx = ${PLACE};
	if (idx >= u.items) { return; }
	let peak = atomicLoad(&sums[${10 * PILOT_MOMENT_WORDS}u * u.items + idx]);
	if (peak == 0u) { return; }
	let to = ${PILOT_PAIR_WORDS}u * atomicAdd(&made[1], 1u);
	packed[to] = idx;
	packed[to + 1u] = peak;
	for (var k = 0u; k < ${5 * PILOT_MOMENT_WORDS}u; k++) {
		let from_ = ${10 * PILOT_MOMENT_WORDS}u * idx + 2u * k;
		packed[to + 2u + k] = bitcast<u32>(f32(atomicLoad(&sums[from_ + 1u])) * 4294967296. + f32(atomicLoad(&sums[from_])));
	}
}
/** 64-bit integers as floats, for the CPU to read. */
@compute @workgroup_size(64) fn settle(${FOLDED}) {
	let idx = ${PLACE};
	if (idx >= u.items) { return; }
	settled[idx] = f32(atomicLoad(&sums[2u * idx + 1u])) * 4294967296. + f32(atomicLoad(&sums[2u * idx]));
}

/** Finds the cell of every row once the cells are settled. */
@compute @workgroup_size(64) fn placeRows(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.rows) { return; }
	let row = rows[i];
	var box = cells[2u * row.leaf];
	var now = tree[row.leaf];
	loop {
		if ((now & ${SPLIT_CELL}u) == 0u) { break; }
		let child = childOf(box, row.at_);
		let middle = 0.5 * (box.xy + box.zw);
		let high = vec2<bool>((child & 1u) != 0u, (child & 2u) != 0u);
		box = vec4f(select(box.xy, middle, high), select(middle, box.zw, high));
		now = tree[(now & ${LOST_CELL}u) + child];
	}
	placeOf[i] = select(now, NONE, now == ${LOST_CELL}u);
}
fn within(box: vec4f, at_: vec2f) -> bool { return all(at_ >= box.xy) && all(at_ <= box.zw); }
fn isIn(j: u32, region: u32) -> bool {
	let cell = placeOf[j];
	if (cell == NONE) { return false; }
	for (var k = lists[cell]; k < lists[cell + 1u]; k++) {
		if ((lists[k] & ~${BOXED_REGION}u) != region) { continue; }
		return (lists[k] & ${BOXED_REGION}u) == 0u || within(boxes[region], rows[j].at_);
	}
	return false;
}
/** What each root of one light brought to a region, once for the root. */
@compute @workgroup_size(64) fn addRegions(${FOLDED}) {
	let i = ${PLACE};
	if (i >= u.rows || rows[i].light != u.light) { return; }
	let cell = placeOf[i];
	if (cell == NONE) { return; }
	let row = rows[i];
	let first = i - placeIn(row);
	for (var k = lists[cell]; k < lists[cell + 1u]; k++) {
		let region = lists[k] & ~${BOXED_REGION}u;
		if ((lists[k] & ${BOXED_REGION}u) != 0u && !within(boxes[region], row.at_)) { continue; }
		var seen = false;
		for (var j = first; j < i && !seen; j++) { seen = isIn(j, region); }
		if (seen) { continue; }
		var rgb = row.rgb;
		for (var j = i + 1u; j < first + countOf(row); j++) {
			if (isIn(j, region)) { rgb += rows[j].rgb; }
		}
		let at_ = ${PILOT_REGION_WORDS}u * region;
		if (u.adding == 0u) {
			atomicMax(&sums[at_ + 17u], bitcast<u32>(max(rgb.x, max(rgb.y, rgb.z))));
			continue;
		}
		atomicAdd(&sums[at_], 1u);
		let light = vec4f(dot(rgb, vec3f(0.2126, 0.7152, 0.0722)), rgb);
		let share = ldexp(light, vec4i(-above(atomicLoad(&sums[at_ + 17u]))));
		for (var c = 0u; c < 4u; c++) {
			add(at_ + 1u + 2u * c, share[c]);
			add(at_ + 9u + 2u * c, share[c] * share[c]);
		}
	}
}
/** The regions that were lit, one after another. */
@compute @workgroup_size(64) fn packRegions(${FOLDED}) {
	let idx = ${PLACE};
	if (idx >= u.items) { return; }
	let at_ = ${PILOT_REGION_WORDS}u * idx;
	let count = atomicLoad(&sums[at_]);
	if (count == 0u) { return; }
	let to = atomicAdd(&made[0], 1u);
	atomicAdd(&made[1u + u.light], 1u);
	if (to >= u.room) { return; }
	packed[${PILOT_PACKED_WORDS}u * to] = idx;
	packed[${PILOT_PACKED_WORDS}u * to + 1u] = count | (u.light << 24u);
	for (var k = 0u; k < 8u; k++) {
		let value = f32(atomicLoad(&sums[at_ + 2u + 2u * k])) * 4294967296. + f32(atomicLoad(&sums[at_ + 1u + 2u * k]));
		packed[${PILOT_PACKED_WORDS}u * to + 2u + k] = bitcast<u32>(value);
	}
	packed[${PILOT_PACKED_WORDS}u * to + 10u] = bitcast<u32>(above(atomicLoad(&sums[at_ + 17u])));
}
`;

/** Takes over the roots of an earlier solve that passed nowhere near what has changed since. */
export const PILOT_KEEP_PROGRAM = /* wgsl */ `
struct Uniforms {
	changed: vec2u, count: u32, light: u32,
	/** Where the roots of this part begin, then and now; the head of the light, and the room for rows. */
	before: u32, now: u32, head: u32, room: u32,
	leaves: u32, _a: u32, _b: u32, _c: u32,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> oldRoots: array<u32>;
@group(0) @binding(2) var<storage, read> oldRows: array<vec4u>;
/** Of each cell then its place now and its area, then of each caster its place now. */
@group(0) @binding(3) var<storage, read> places: array<u32>;
@group(0) @binding(4) var<storage, read_write> heads: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read_write> roots: array<u32>;
@group(0) @binding(6) var<storage, read_write> rows: array<vec4u>;

@compute @workgroup_size(64) fn keepRows(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.count) { return; }
	let old = ${PILOT_ROOT_WORDS}u * (u.before + g.x);
	let state = oldRoots[old + 3u];
	if (state == 0u) { return; }
	if (((oldRoots[old] & u.changed.x) | (oldRoots[old + 1u] & u.changed.y)) != 0u) { return; }
	let first = oldRoots[old + 2u];
	let lit = state & 0xffu;
	for (var k = 0u; k < lit; k++) {
		if (places[2u * oldRows[3u * (first + k)].x] == ${NO_NODE}u) { return; }
	}
	var to = 0u;
	if (lit > 0u) {
		to = atomicAdd(&heads[0], lit);
		if (to + lit > u.room) { return; }
	}
	for (var k = 0u; k < lit; k++) {
		var where_ = oldRows[3u * (first + k)];
		var light = oldRows[3u * (first + k) + 2u];
		let area = bitcast<f32>(places[2u * where_.x + 1u]);
		let rgb = bitcast<vec3f>(light.xyz);
		light.w = bitcast<u32>(dot(rgb, rgb) / area);
		let caster = where_.z >> 16u;
		if (caster != 0xffffu) { where_.z = (where_.z & 0xffffu) | (places[2u * u.leaves + caster] << 16u); }
		where_.x = places[2u * where_.x];
		where_.w = u.light;
		rows[3u * (to + k)] = where_;
		rows[3u * (to + k) + 1u] = oldRows[3u * (first + k) + 1u];
		rows[3u * (to + k) + 2u] = light;
	}
	let work = oldRoots[old + 4u];
	let aim = u.head + ${PILOT_HEAD_WORDS}u + ${PILOT_AIM_WORDS}u * (work >> 16u);
	atomicAdd(&heads[aim], 1u);
	atomicAdd(&heads[aim + 1u], work & 0xffffu);
	atomicAdd(&heads[u.head], 1u);
	atomicAdd(&heads[u.head + 1u], work & 0xffffu);
	let now = ${PILOT_ROOT_WORDS}u * (u.now + g.x);
	roots[now] = oldRoots[old];
	roots[now + 1u] = oldRoots[old + 1u];
	roots[now + 2u] = to;
	roots[now + 3u] = state;
	roots[now + 4u] = work;
}
`;
