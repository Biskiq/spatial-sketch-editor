import {
	SCENE_PRESENTATION_APERTURE_MAX,
	SCENE_PRESENTATION_APERTURE_MIN,
	SCENE_PRESENTATION_BOUNCE_GAIN_MAX,
	SCENE_PRESENTATION_COLOUR_KINDS,
	SCENE_PRESENTATION_EDGE_MAX,
	SCENE_PRESENTATION_EDGE_MIN,
	SCENE_PRESENTATION_FOCUS_METERS_MAX,
	SCENE_PRESENTATION_FOCUS_METERS_MIN,
	SCENE_PRESENTATION_HALO_MAX,
	SCENE_PRESENTATION_HALO_MIN,
	SCENE_PRESENTATION_LOOK_SCALE_MAX,
	SCENE_PRESENTATION_LOOK_SCALE_MIN,
	SCENE_PRESENTATION_MARK_METERS_MAX,
	SCENE_PRESENTATION_MARK_METERS_MIN,
	SCENE_PRESENTATION_PALETTES,
	SCENE_PRESENTATION_SEED_MAX,
	SCENE_PRESENTATION_SOURCE_ANGULAR_SCALE_MAX,
	SCENE_PRESENTATION_SOURCE_ANGULAR_SCALE_MIN,
	SCENE_PRESENTATION_TONE_MAX,
	SCENE_PRESENTATION_TONE_MIN,
	type ScenePresentation,
	type ScenePresentationBounce,
	type ScenePresentationColourKind,
	type ScenePresentationMiniature,
	type ScenePresentationSourceAngularScale,
} from '../../scene/presentation-contracts';
import type { ShapeReader } from '../../strict-shape';
import { SCENE_UNIT_FORMAT_VERSION } from '../types';

function readBoundedNumber(
	reader: ShapeReader,
	value: unknown,
	path: string,
	min: number,
	max: number,
	integer = false,
): number {
	if (
		typeof value === 'number' &&
		Number.isFinite(value) &&
		value >= min &&
		value <= max &&
		(!integer || Number.isInteger(value))
	)
		return value + 0;
	reader.problem(
		path,
		'invalid_value',
		`${path} must be ${integer ? 'an integer ' : ''}within [${min}, ${max}]`,
	);
	return min;
}

function readColourPresentation(
	reader: ShapeReader,
	record: Record<string, unknown>,
	path: string,
): ScenePresentation | undefined {
	const kind = SCENE_PRESENTATION_COLOUR_KINDS.find((choice) => choice === record.kind);
	if (kind === undefined) {
		reader.problem(
			`${path}.kind`,
			'invalid_value',
			`${path}.kind must be one of ${SCENE_PRESENTATION_COLOUR_KINDS.join(', ')}`,
		);
	}
	const palette = SCENE_PRESENTATION_PALETTES.find((choice) => choice === record.palette);
	if (palette === undefined) {
		reader.problem(
			`${path}.palette`,
			'invalid_value',
			`${path}.palette must be one of ${SCENE_PRESENTATION_PALETTES.join(', ')}`,
		);
	}
	const seed = readBoundedNumber(
		reader,
		record.seed,
		`${path}.seed`,
		0,
		SCENE_PRESENTATION_SEED_MAX,
		true,
	);
	const markMeters = readBoundedNumber(
		reader,
		record.markMeters,
		`${path}.markMeters`,
		SCENE_PRESENTATION_MARK_METERS_MIN,
		SCENE_PRESENTATION_MARK_METERS_MAX,
	);
	const edge = readBoundedNumber(
		reader,
		record.edge,
		`${path}.edge`,
		SCENE_PRESENTATION_EDGE_MIN,
		SCENE_PRESENTATION_EDGE_MAX,
	);
	const tone = readBoundedNumber(
		reader,
		record.tone,
		`${path}.tone`,
		SCENE_PRESENTATION_TONE_MIN,
		SCENE_PRESENTATION_TONE_MAX,
	);
	let bounce: ScenePresentationBounce | undefined;
	if (record.bounce !== undefined) {
		const bounceRecord = reader.object(record.bounce, `${path}.bounce`, [
			'kind',
			'firstDiffuse',
			'higherDiffuse',
		]);
		if (bounceRecord !== null) {
			if (bounceRecord.kind !== 'artistic') {
				reader.problem(
					`${path}.bounce.kind`,
					'invalid_value',
					`${path}.bounce.kind must be "artistic"`,
				);
			}
			bounce = {
				kind: 'artistic',
				firstDiffuse: readBoundedNumber(
					reader,
					bounceRecord.firstDiffuse,
					`${path}.bounce.firstDiffuse`,
					0,
					SCENE_PRESENTATION_BOUNCE_GAIN_MAX,
				),
				higherDiffuse: readBoundedNumber(
					reader,
					bounceRecord.higherDiffuse,
					`${path}.bounce.higherDiffuse`,
					0,
					SCENE_PRESENTATION_BOUNCE_GAIN_MAX,
				),
			};
		}
	}
	if (kind === undefined || palette === undefined) return undefined;
	const value: ScenePresentation & { kind: ScenePresentationColourKind } = {
		kind,
		seed,
		markMeters,
		edge,
		tone,
		palette,
		...(bounce === undefined ? {} : { bounce }),
	};
	return value;
}

/** Strict read of the Scene 27 expressive presentation record. */
export function readPresentation(
	reader: ShapeReader,
	input: unknown,
	path = '$.environment.presentation',
	allowMiniature = true,
): ScenePresentation | undefined {
	const rawKind =
		input !== null && typeof input === 'object' && !Array.isArray(input)
			? (input as Record<string, unknown>).kind
			: undefined;
	if (rawKind === 'miniature') {
		const record = reader.object(input, path, [
			'kind',
			'lookScale',
			'focusMeters',
			'aperture',
			'halo',
			'sourceAngularScale',
		]);
		if (record === null) return undefined;
		if (!allowMiniature) {
			reader.problem(
				`${path}.kind`,
				'invalid_value',
				`${path}.kind "miniature" requires Scene ${SCENE_UNIT_FORMAT_VERSION}`,
			);
		}
		const lookScale = readBoundedNumber(
			reader,
			record.lookScale,
			`${path}.lookScale`,
			SCENE_PRESENTATION_LOOK_SCALE_MIN,
			SCENE_PRESENTATION_LOOK_SCALE_MAX,
		);
		const halo = readBoundedNumber(
			reader,
			record.halo,
			`${path}.halo`,
			SCENE_PRESENTATION_HALO_MIN,
			SCENE_PRESENTATION_HALO_MAX,
		);
		let focusMeters: number | undefined;
		if (record.focusMeters !== undefined) {
			focusMeters = readBoundedNumber(
				reader,
				record.focusMeters,
				`${path}.focusMeters`,
				SCENE_PRESENTATION_FOCUS_METERS_MIN,
				SCENE_PRESENTATION_FOCUS_METERS_MAX,
			);
		}
		let aperture: number | undefined;
		if (record.aperture !== undefined) {
			aperture = readBoundedNumber(
				reader,
				record.aperture,
				`${path}.aperture`,
				SCENE_PRESENTATION_APERTURE_MIN,
				SCENE_PRESENTATION_APERTURE_MAX,
			);
		}
		let sourceAngularScale: ScenePresentationSourceAngularScale | undefined;
		if (record.sourceAngularScale !== undefined) {
			const scaleRecord = reader.object(record.sourceAngularScale, `${path}.sourceAngularScale`, [
				'kind',
				'scale',
			]);
			if (scaleRecord !== null) {
				if (scaleRecord.kind !== 'artistic') {
					reader.problem(
						`${path}.sourceAngularScale.kind`,
						'invalid_value',
						`${path}.sourceAngularScale.kind must be "artistic"`,
					);
				}
				sourceAngularScale = {
					kind: 'artistic',
					scale: readBoundedNumber(
						reader,
						scaleRecord.scale,
						`${path}.sourceAngularScale.scale`,
						SCENE_PRESENTATION_SOURCE_ANGULAR_SCALE_MIN,
						SCENE_PRESENTATION_SOURCE_ANGULAR_SCALE_MAX,
					),
				};
			}
		}
		const miniature: ScenePresentationMiniature = {
			kind: 'miniature',
			lookScale,
			...(focusMeters === undefined ? {} : { focusMeters }),
			...(aperture === undefined ? {} : { aperture }),
			halo,
			...(sourceAngularScale === undefined ? {} : { sourceAngularScale }),
		};
		return miniature;
	}
	const record = reader.object(input, path, [
		'kind',
		'seed',
		'markMeters',
		'edge',
		'tone',
		'palette',
		'bounce',
	]);
	if (record === null) return undefined;
	return readColourPresentation(reader, record, path);
}
