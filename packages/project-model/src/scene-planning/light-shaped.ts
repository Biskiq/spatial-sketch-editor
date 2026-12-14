/**
 * G1 shaped-fixture field rules for `update-light`: an area light's size and
 * flux, a Point's pinned profile, and the one explicit flux edit that
 * renormalizes a profiled Point's peak candela.
 */
import type { SceneLightEntity } from '../scene';
import { integrateTable, tablePeak, validatePhotometricTable } from '../photometry/type-c';
import {
	MAX_AREA_LIGHT_EDGE_METERS,
	MAX_LIGHT_FLUX_LUMENS,
	fluxLumens,
	type SceneLightFlux,
	type SceneLightProfile,
} from '../scene/light-sources';
import { invalid, type LightUpdate } from './light-operations';
import type { SceneOperationRefusal } from './operations';

/** The peak candela that gives a profiled Point the requested total flux. */
export function profiledIntensityForFlux(profile: SceneLightProfile, lumens: number): number {
	const total = integrateTable(profile.table);
	return total > 0 ? (lumens * tablePeak(profile.table).value) / total : 0;
}

/** A profiled Point's emitted flux: Φ = intensity · ∫h dω / h_peak. */
export function profiledPointFlux(intensity: number, profile: SceneLightProfile): number {
	const peak = tablePeak(profile.table).value;
	return peak > 0 ? (intensity * integrateTable(profile.table)) / peak : 0;
}

function validFlux(flux: SceneLightFlux): boolean {
	const lumens = fluxLumens(flux);
	const calibrated =
		flux.unit === 'lm' || (Number.isFinite(flux.lumensPerUnit) && flux.lumensPerUnit > 0);
	return calibrated && Number.isFinite(lumens) && lumens >= 0 && lumens <= MAX_LIGHT_FLUX_LUMENS;
}

function validEdge(value: number | undefined): boolean {
	return (
		value === undefined ||
		(Number.isFinite(value) && value > 0 && value <= MAX_AREA_LIGHT_EDGE_METERS)
	);
}

/** Field-family refusals for the G1 kinds, before any value is written. */
export function shapedFixtureRefusal(
	existing: SceneLightEntity,
	update: LightUpdate,
): SceneOperationRefusal | null {
	const areaFields = ['width', 'height', 'flux'].filter((key) => Object.hasOwn(update, key));
	const punctualFields = [
		'intensity',
		'range',
		'angle',
		'penumbra',
		'profile',
		'profileFluxLumens',
	].filter((key) => Object.hasOwn(update, key));
	if (existing.light === 'area') {
		if (punctualFields.length > 0)
			return invalid('Area lights use width, height and flux.', punctualFields);
		if (!validEdge(update.width) || !validEdge(update.height)) {
			return invalid(`An area light edge must be in (0, ${MAX_AREA_LIGHT_EDGE_METERS}] metres.`, [
				'width',
				'height',
			]);
		}
		if (update.flux !== undefined && !validFlux(update.flux)) {
			return invalid('Area light flux must be calibrated and within the admitted lumen range.', [
				'flux',
			]);
		}
		return null;
	}
	if (areaFields.length > 0)
		return invalid('Only area lights use width, height and flux.', areaFields);
	const profileFields = ['profile', 'profileFluxLumens'].filter((key) =>
		Object.hasOwn(update, key),
	);
	if (existing.light !== 'point' && profileFields.length > 0) {
		return invalid('Only Point lights pin an angular profile.', profileFields);
	}
	if (update.profile) {
		const issues = validatePhotometricTable(update.profile.table);
		if (issues.length > 0) return invalid(issues[0]!.message, ['profile', issues[0]!.code]);
	}
	if (update.profileFluxLumens !== undefined) {
		const profile = update.profile ?? (existing.light === 'point' ? existing.profile : undefined);
		if (!profile) return invalid('A flux edit needs a pinned profile.', ['profileFluxLumens']);
		if (update.intensity !== undefined) {
			return invalid('A flux edit renormalizes intensity; send one of them.', [
				'intensity',
				'profileFluxLumens',
			]);
		}
		const lumens = update.profileFluxLumens;
		if (!(Number.isFinite(lumens) && lumens >= 0 && lumens <= MAX_LIGHT_FLUX_LUMENS)) {
			return invalid('A profiled flux must be within the admitted lumen range.', [
				'profileFluxLumens',
			]);
		}
	}
	return null;
}
