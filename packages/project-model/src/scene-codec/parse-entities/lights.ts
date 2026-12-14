/**
 * Scene light admission: Point (optionally with a G1 pinned Type C profile),
 * Spot, and the G1 one-sided area rectangle. Tagged `@internal`.
 */
import type { SceneLightEntity, SceneLightKind } from '../../scene';
import {
	MAX_AREA_LIGHT_EDGE_METERS,
	readSceneLightFlux,
	readSceneLightProfile,
	type LightFieldReport,
} from '../../scene/light-sources';
import type { SceneDocumentIssue } from '../types';
import {
	HEX_COLOR_PATTERN,
	SCENE_LIGHT_KINDS,
	addIssue,
	assertAllowedKeys,
	readRequiredBoolean,
	readRequiredNumber,
	readRequiredString,
	rejectRoomId,
	type JsonRecord,
} from '../readers';
import { parseEntityTransform } from './entities';

/**
 * The retired authored light kind. It is not in `SCENE_LIGHT_KINDS`; it is
 * recognised only so the codec can refuse it with a typed error that names the
 * entity. There is no conversion: the Sky owns the only Sun.
 */
const RETIRED_DIRECTIONAL_LIGHT = 'directional';

function describeRetiredLight(id: string | undefined, name: string | undefined): string {
	if (id && name) return `entity "${id}" ("${name}")`;
	if (id) return `entity "${id}"`;
	return 'an entity';
}

const report =
	(issues: SceneDocumentIssue[]): LightFieldReport =>
	(path, code, message) =>
		addIssue(issues, path, code, message);

const SHARED_KEYS = ['kind', 'id', 'name', 'roomId', 'light', 'color', 'castShadow'] as const;
const TRANSFORM_KEYS = ['position', 'rotation', 'scale'] as const;

export function parseLightEntity(
	input: JsonRecord,
	path: string,
	issues: SceneDocumentIssue[],
): SceneLightEntity | undefined {
	const lightRaw = typeof input.light === 'string' ? input.light : undefined;
	assertAllowedKeys(
		input,
		lightRaw === 'area'
			? [...SHARED_KEYS, 'width', 'height', 'flux', 'position', 'rotation']
			: [
					...SHARED_KEYS,
					'intensity',
					'range',
					'angle',
					'penumbra',
					...(lightRaw === 'point' ? ['profile'] : []),
					...TRANSFORM_KEYS,
				],
		path,
		issues,
	);
	const id = readRequiredString(input, 'id', path, issues);
	const name = readRequiredString(input, 'name', path, issues);
	rejectRoomId(input, 'roomId', path, issues);
	readRequiredString(input, 'light', path, issues);
	const light =
		lightRaw && (SCENE_LIGHT_KINDS as readonly string[]).includes(lightRaw)
			? (lightRaw as SceneLightKind)
			: undefined;
	if (lightRaw === RETIRED_DIRECTIONAL_LIGHT) {
		addIssue(
			issues,
			`${path}.light`,
			'unsupported_light_kind',
			`This project uses a light kind that is no longer supported: ${describeRetiredLight(id, name)} is a Directional light. The Sky owns the only Sun.`,
		);
	} else if (lightRaw && !light) {
		addIssue(issues, `${path}.light`, 'invalid_light', `Invalid light kind: ${lightRaw}`);
	}
	const color = readRequiredString(input, 'color', path, issues);
	if (color && !HEX_COLOR_PATTERN.test(color)) {
		addIssue(issues, `${path}.color`, 'invalid_color', 'Expected a #rrggbb color string');
	}
	if (light === 'area') {
		const castShadow = readRequiredBoolean(input, 'castShadow', path, issues);
		const transform = parseEntityTransform(input, path, issues);
		const width = readAreaEdge(input, 'width', path, issues);
		const height = readAreaEdge(input, 'height', path, issues);
		const flux = readSceneLightFlux(input.flux, `${path}.flux`, report(issues));
		const colorValid = Boolean(color && HEX_COLOR_PATTERN.test(color));
		if (!id || !name || !colorValid || castShadow === undefined || !transform) return undefined;
		if (width === undefined || height === undefined || flux === undefined) return undefined;
		return {
			kind: 'light',
			id,
			name,
			light: 'area',
			color: color!,
			width,
			height,
			flux,
			castShadow,
			position: transform.position,
			rotation: transform.rotation,
		};
	}
	const intensity = readRequiredNumber(input, 'intensity', path, issues);
	if (intensity !== undefined && (!Number.isFinite(intensity) || intensity < 0)) {
		addIssue(
			issues,
			`${path}.intensity`,
			'invalid_intensity',
			'Intensity must be a finite number ≥ 0',
		);
	}
	let range: number | undefined;
	if ('range' in input) {
		range = readRequiredNumber(input, 'range', path, issues);
		if (range !== undefined && (!Number.isFinite(range) || range <= 0)) {
			addIssue(
				issues,
				`${path}.range`,
				'invalid_range',
				'Range must be a finite number greater than zero',
			);
			range = undefined;
		}
	}
	let angle: number | undefined;
	if ('angle' in input) {
		angle = readRequiredNumber(input, 'angle', path, issues);
		if (angle !== undefined && (!Number.isFinite(angle) || angle <= 0 || angle > Math.PI)) {
			addIssue(issues, `${path}.angle`, 'invalid_angle', 'Angle must be in (0, π] radians');
			angle = undefined;
		}
	}
	let penumbra: number | undefined;
	if ('penumbra' in input) {
		penumbra = readRequiredNumber(input, 'penumbra', path, issues);
		if (penumbra !== undefined && (!Number.isFinite(penumbra) || penumbra < 0 || penumbra > 1)) {
			addIssue(issues, `${path}.penumbra`, 'invalid_penumbra', 'Penumbra must be in [0, 1]');
			penumbra = undefined;
		}
	}
	if (light === 'point') {
		if ('angle' in input)
			addIssue(issues, `${path}.angle`, 'unexpected_property', 'Point lights do not use angle');
		if ('penumbra' in input) {
			addIssue(
				issues,
				`${path}.penumbra`,
				'unexpected_property',
				'Point lights do not use penumbra',
			);
		}
	} else if (light === 'spot') {
		if (!('angle' in input)) {
			addIssue(issues, `${path}.angle`, 'missing_property', 'Spot lights require angle');
		}
	}
	const profile =
		light === 'point' && 'profile' in input
			? readSceneLightProfile(input.profile, `${path}.profile`, report(issues))
			: undefined;
	const castShadow = readRequiredBoolean(input, 'castShadow', path, issues);
	const transform = parseEntityTransform(input, path, issues);
	const colorValid = Boolean(color && HEX_COLOR_PATTERN.test(color));
	const intensityValid = intensity !== undefined && Number.isFinite(intensity) && intensity >= 0;
	const rangeOk = !('range' in input) || range !== undefined;
	const angleOk =
		light === 'spot' ? angle !== undefined : !('angle' in input) || angle !== undefined;
	const penumbraOk = !('penumbra' in input) || penumbra !== undefined;
	const profileOk = !(light === 'point' && 'profile' in input) || profile !== undefined;
	if (
		!id ||
		!name ||
		!light ||
		!colorValid ||
		!intensityValid ||
		castShadow === undefined ||
		!transform ||
		!rangeOk ||
		!angleOk ||
		!penumbraOk ||
		!profileOk
	) {
		return undefined;
	}
	if (light === 'spot') {
		return {
			kind: 'light',
			id,
			name,
			light: 'spot',
			color: color!,
			intensity: intensity!,
			angle: angle!,
			castShadow,
			...transform,
			...(range === undefined ? {} : { range }),
			...(penumbra === undefined ? {} : { penumbra }),
		};
	}
	return {
		kind: 'light',
		id,
		name,
		light: 'point',
		color: color!,
		intensity: intensity!,
		castShadow,
		...transform,
		...(range === undefined ? {} : { range }),
		...(profile === undefined ? {} : { profile }),
	};
}

function readAreaEdge(
	input: JsonRecord,
	key: 'width' | 'height',
	path: string,
	issues: SceneDocumentIssue[],
): number | undefined {
	const value = readRequiredNumber(input, key, path, issues);
	if (value === undefined) return undefined;
	if (!Number.isFinite(value) || value <= 0 || value > MAX_AREA_LIGHT_EDGE_METERS) {
		addIssue(
			issues,
			`${path}.${key}`,
			'invalid_area_size',
			`An area light ${key} must be in (0, ${MAX_AREA_LIGHT_EDGE_METERS}] metres`,
		);
		return undefined;
	}
	return value;
}
