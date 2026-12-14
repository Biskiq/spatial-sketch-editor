/**
 * The canonical identity of a {@link MaterialDescriptor}: a stable text that is
 * a function of the descriptor's meaning, so one meaning shares one live
 * material. Kept beside the dependency-free descriptor so that module stays
 * pure data; this one owns only the key grammar.
 */
import {
	MATERIAL_TEXTURE_SLOTS,
	type FinishMapRole,
	type FinishSamplingPlanEntry,
	type MaterialColor,
	type MaterialDescriptor,
	type StandardFinishPlan,
} from './material-descriptor';

function hex2(value: number): string {
	return value.toString(16).padStart(2, '0');
}

/** `#rrggbb`, lowercase, from the two forms a call site may write. */
export function canonicalColor(color: MaterialColor): string {
	if (typeof color === 'number') {
		if (!Number.isFinite(color) || color < 0 || color > 0xffffff) {
			throw new Error(`material descriptor colour ${color} is not a packed 24-bit RGB value`);
		}
		return `#${hex2((color >> 16) & 0xff)}${hex2((color >> 8) & 0xff)}${hex2(color & 0xff)}`;
	}
	const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
	if (match === null) {
		throw new Error(`material descriptor colour "${color}" is not #rgb or #rrggbb`);
	}
	const digits = match[1]!.toLowerCase();
	return digits.length === 3
		? `#${digits[0]!}${digits[0]!}${digits[1]!}${digits[1]!}${digits[2]!}${digits[2]!}`
		: `#${digits}`;
}

/** A number as its canonical key text; `-0` and `0` are the same value to Three. */
function num(value: number): string {
	if (!Number.isFinite(value)) throw new Error(`material descriptor value ${value} is not finite`);
	return String(value === 0 ? 0 : value);
}

/** A bound texture's identity, encoded so it cannot read as a field separator. */
function textureIdentity(map: string | undefined): string {
	return map === undefined ? '-' : encodeURIComponent(map);
}

function bool(value: boolean | undefined, fallback: boolean): string {
	return (value ?? fallback) ? '1' : '0';
}

/** One plan entry as canonical key text; every field the sample graph reads. */
function finishEntryKey(entry: FinishSamplingPlanEntry): string {
	return [
		entry.role,
		encodeURIComponent(entry.view),
		entry.uvSet,
		entry.origin,
		entry.repeat.map(num).join(','),
		num(entry.rotation),
		entry.offset.map(num).join(','),
		entry.convention ?? '-',
		entry.component ?? '-',
		entry.invert === true ? '1' : '0',
	].join(':');
}

/** The canonical text of a sampled plan, sorted by role. */
function finishKey(plan: StandardFinishPlan): string {
	const order: readonly FinishMapRole[] = [
		'color',
		'normal',
		'roughness',
		'metalness',
		'occlusion',
	];
	return [
		plan.profile,
		`ao=${num(plan.occlusionStrength)}`,
		`ns=${num(plan.normalScale)}`,
		[...plan.entries]
			.sort((left, right) => order.indexOf(left.role) - order.indexOf(right.role))
			.map(finishEntryKey)
			.join(';'),
	].join('|');
}

/** Every plan field enters the key (F4): canonical JSON with sorted keys and finite numbers. */
function planKey(name: string, w: object): string {
	return `${name}=${JSON.stringify(w, (_key, value: unknown) => {
		if (typeof value === 'number') return num(value);
		if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
		const record = value as Record<string, unknown>;
		const keys = Object.keys(record).sort();
		return Object.fromEntries(keys.map((k) => [k, record[k]]));
	})}`;
}

/**
 * The canonical key for `descriptor`.
 *
 * Shape: `<kind>|field=value|field=value…`, fields always in the same order, so
 * the text is a stable function of the descriptor's *meaning*.
 */
export function materialKey(descriptor: MaterialDescriptor): string {
	switch (descriptor.kind) {
		case 'standard':
			return [
				'standard',
				`color=${canonicalColor(descriptor.color)}`,
				`roughness=${num(descriptor.roughness)}`,
				`metalness=${num(descriptor.metalness)}`,
				`emissive=${canonicalColor(descriptor.emissive ?? 0x000000)}`,
				`emissiveIntensity=${num(descriptor.emissiveIntensity ?? 1)}`,
				// Only the owner is identity. The emitted value is a uniform the
				// owning surface updates in place, so an emission edit allocates no
				// material, uploads no texture and builds no pipeline.
				...(descriptor.glowKey === undefined
					? []
					: [`glow=${encodeURIComponent(descriptor.glowKey)}`]),
				`toneMapped=${bool(descriptor.toneMapped, true)}`,
				`wireframe=${bool(descriptor.wireframe, false)}`,
				`normalScale=${num(descriptor.normalScale?.[0] ?? 1)},${num(
					descriptor.normalScale?.[1] ?? 1,
				)}`,
				// Fixed slot order, `-` for an unbound slot: the key is a function of
				// which variants are bound, not of how the record was spelled.
				`textures=${MATERIAL_TEXTURE_SLOTS.map(
					(slot) => `${slot}:${descriptor.textures?.[slot] ?? '-'}`,
				).join(';')}`,
				// Appended only when sampled: an untextured descriptor keeps its exact
				// pre-S8 key, and a sampled one can never share it.
				...(descriptor.finish === undefined ? [] : [`finish=${finishKey(descriptor.finish)}`]),
				...(['solidWood', 'craftSurface'] as const).flatMap((k) =>
					descriptor[k] ? [planKey(k, descriptor[k])] : [],
				),
				...(descriptor.thinPane === undefined
					? []
					: [
							`thinPane=${canonicalColor(descriptor.thinPane.colour)},${num(
								descriptor.thinPane.roughness,
							)}`,
						]),
				...(descriptor.opticalSolid === undefined
					? []
					: [`opticalSolid=${JSON.stringify(descriptor.opticalSolid)}`]),
				// Appended only for a cutout: an opaque descriptor keeps its key.
				...(descriptor.alphaTest === undefined ? [] : [`alphaTest=${num(descriptor.alphaTest)}`]),
				// Absent keeps the normal surface's key exactly; a twin is a distinct
				// lease, never a second use of the same instance.
				...(descriptor.clip === false ? ['clip=0'] : []),
				...(descriptor.polygonOffset
					? [`polygonOffset=${descriptor.polygonOffset.map(num).join(',')}`]
					: []),
				...(descriptor.cutaway === true ? ['cutaway=1'] : []),
			].join('|');
		case 'basic':
			return [
				'basic',
				`color=${canonicalColor(descriptor.color)}`,
				// Appended only when sampled: an 8-bit basic surface keeps its exact key,
				// and a scene-linear one can never share it.
				...(descriptor.linear === undefined
					? []
					: [`linear=${descriptor.linear.map(num).join(',')}`]),
				`wireframe=${bool(descriptor.wireframe, false)}`,
				`toneMapped=${bool(descriptor.toneMapped, true)}`,
				`vertexColors=${bool(descriptor.vertexColors, false)}`,
				`depthWrite=${bool(descriptor.depthWrite, true)}`,
				// Absent keeps today's key exactly; `clip: false` is a distinct surface.
				...(descriptor.clip === false ? ['clip=0'] : []),
				...(descriptor.cutaway === true ? ['cutaway=1'] : []),
			].join('|');
		case 'lambert':
			return [
				'lambert',
				`color=${canonicalColor(descriptor.color ?? 0xffffff)}`,
				`map=${textureIdentity(descriptor.map)}`,
				`transparent=${bool(descriptor.transparent, false)}`,
				`opacity=${num(descriptor.opacity ?? 1)}`,
				`depthWrite=${bool(descriptor.depthWrite, true)}`,
				`vertexColors=${bool(descriptor.vertexColors, false)}`,
				// Absent keeps the pre-mask key exactly; a shadow silhouette is a
				// distinct lease from a surface that casts nothing.
				...(descriptor.shadowAlpha === undefined
					? []
					: [`shadowAlpha=${num(descriptor.shadowAlpha)}`]),
				...(descriptor.fog === false ? ['fog=0'] : []),
				...(descriptor.clip === false ? ['clip=0'] : []),
				...(descriptor.skylight === undefined ? [] : [`skylight=${descriptor.skylight}`]),
				...(descriptor.cutaway === true ? ['cutaway=1'] : []),
			].join('|');
		case 'imported': {
			// The asset is an approved URL: encoded so no character of it can be
			// mistaken for a field separator, and the remap is nested in brackets.
			const remap =
				descriptor.remap === undefined
					? '-'
					: `[${materialKey({ kind: 'standard', ...descriptor.remap })}]`;
			return [
				'imported',
				`asset=${encodeURIComponent(descriptor.asset)}`,
				`mesh=${num(descriptor.mesh)}`,
				`slot=${num(descriptor.slot)}`,
				`wireframe=${bool(descriptor.wireframe, false)}`,
				// Appended only when present: a Natural imported surface keeps the
				// exact pre-S6 canonical key.
				...(descriptor.treatment === undefined ? [] : [`treatment=${descriptor.treatment}`]),
				// A receiver primitive's own material is owned per emission site; the
				// remap carries its own owner nested in the standard key.
				...(descriptor.remap === undefined && descriptor.glowKey !== undefined
					? [`glow=${encodeURIComponent(descriptor.glowKey)}`]
					: []),
				`remap=${remap}`,
			].join('|');
		}
		case 'shadow': {
			const offset = descriptor.polygonOffset ?? false;
			return [
				'shadow',
				`opacity=${num(descriptor.opacity ?? 1)}`,
				`depthWrite=${bool(descriptor.depthWrite, true)}`,
				`polygonOffset=${bool(offset, false)}`,
				// The factor and units are read only when the offset is on; normalising
				// them to zero keeps an off descriptor one key however it is spelled.
				`polygonOffsetFactor=${num(offset ? (descriptor.polygonOffsetFactor ?? 0) : 0)}`,
				`polygonOffsetUnits=${num(offset ? (descriptor.polygonOffsetUnits ?? 0) : 0)}`,
			].join('|');
		}
	}
}
