/**
 * Appearance issues service.
 *
 * Merges two sources into one session-only model feeding the Head pill,
 * Repair drawer, Card diagnostic strip, Subject-card *Needs repair* badge and
 * Stage amber hatch layer:
 *
 * 1. **Static** — `inspectFinish` per accepted revision (`missing-image`,
 *  `missing-pin`, `missing-uv`, `missing-normal-frame`,
 *  `mapping-requires-metric-basis`).
 * 2. **Runtime** — per-target outcomes from the four Stage `acquireFinishViews`
 *  callers (`image-unavailable`, `image-unreachable`, `image-mismatch`,
 *  `image-undecodable`). `pending` and `budget` targets never count as
 *  issues and are never hatched.
 *
 * A byte/acquisition incident is keyed by the exact pinned asset `(id, sha256)`.
 * Every Finish, role and target that samples that pin joins one incident, so a
 * shared image is diagnosed once. The incident also retains every one of those
 * `(Finish, target, role, binding)` associations: an action opened on one Finish
 * must not inherit another Finish's roles.
 *
 * A qualification incident (mapping, normal frame, target analysis) is not an
 * asset incident. The same bytes can qualify differently per target and role, so
 * it keeps its Finish, exact failing target, role and code. A repair dispatches
 * against that association, never the bucket's primary role.
 *
 * `affected` is strictly the failing/named subset of a Finish's users.
 * A session-owned fix list feeds *Repaired (…)*; entries with
 * `history: 'authored'` drop if Undo brings their issue back, while
 * `history: 'none'` (exact-byte `Relink…`) entries stay. A Relink is not
 * recorded until every affected target reports a current successful draw of
 * the repaired pin. A changed or removed target is dropped, not confirmed by an
 * unrelated newer draw. Never serialized; cleared on project switch.
 */
import type { MapRole, TargetAnalysis } from '@portfolio/project-model/materials';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import {
	analysisSubjectOf,
	finishRefOfKey,
	inspectFinish,
	type FinishKey,
	type InspectedFinishUser,
} from '@portfolio/project-model/scene-planning';
import {
	beginFinishOutcomeRequest,
	type FinishTargetOutcome,
} from '$lib/render/resources/finish-outcome-sink';
import { createRetryLedger } from './appearance/retry-ledger.svelte';
import { repairSurfaceRef } from './appearance/surface-ref';
import {
	PROJECT_ASSET_URI,
	activeFinishKeys,
	activeTargetKeys,
	assetIdForFinishRole,
	canonicalFinishKey,
	pinForAsset,
} from './appearance/finish-associations';
import {
	incidentKey,
	isAssetContentIncident,
	primaryIncidentCode,
} from './appearance/incident-identity';
import {
	actionsForIssue,
	classifyRuntimeFailure,
	issueCopy,
	type AppearanceIssueAction,
	type AppearanceIssueCode,
} from './appearance/issue-copy';
import {
	createRelinkConfirmation,
	type RelinkIssue,
} from './appearance/relink-confirmation.svelte';
export { repairSurfaceRef };
export { actionsForIssue, classifyRuntimeFailure };
export type {
	AppearanceIssueAction,
	AppearanceIssueActionKind,
	AppearanceIssueCode,
	RuntimeRepairCode,
	StaticRepairCode,
} from './appearance/issue-copy';

const STATIC_REPAIR_CODES = new Set<string>([
	'missing-image',
	'missing-pin',
	'missing-uv',
	'missing-normal-frame',
	'mapping-requires-metric-basis',
	'unsupported-target',
	'target-analysis-failed',
]);

const ROLE_ORDER: readonly MapRole[] = ['color', 'normal', 'roughness', 'metalness', 'occlusion'];

/** One target's relationship to the pinned asset, retained inside the incident. */
export type AppearanceIssueAssociation = {
	readonly finishKey: FinishKey;
	readonly finishName: string;
	readonly targetKey: string;
	readonly role: MapRole | null;
	readonly assetId: string | null;
	readonly pin: string | null;
};

export type AppearanceIssue = {
	readonly id: string;
	/** The primary Finish; `finishKeys` carries every Finish sharing this pin. */
	readonly finishKey: FinishKey;
	readonly finishName: string;
	readonly finishKeys: readonly FinishKey[];
	readonly finishNames: readonly string[];
	readonly code: AppearanceIssueCode;
	/** The primary role; `roles` carries every role sampling this pin. */
	readonly role: MapRole | null;
	readonly roles: readonly MapRole[];
	readonly source: 'static' | 'runtime';
	/** Target keys (`entity:<id>` or `surface:<surfaceKey>`) actually failing. */
	readonly affected: readonly string[];
	/** The same targets in the creator's terms (e.g. `Wall 1 · Inside`). */
	readonly places: readonly string[];
	/** Every Finish/target/role that names this pin; never a flattened role union. */
	readonly associations: readonly AppearanceIssueAssociation[];
	/** Targets whose host facts provide a metric basis, for mapping actions. */
	readonly metricBasisTargets: readonly string[];
	readonly title: string;
	readonly text: string;
	/** File / asset label when known (shown in monospace in the diagnostic strip). */
	readonly file: string | null;
	/** Project asset id when the failing image is a project-owned texture resource. */
	readonly assetId: string | null;
	/** The exact saved sha256 pin; part of the incident identity. */
	readonly pin: string | null;
	/** Expected sha256 pin when the project holds one for `assetId` (enables Relink…). */
	readonly expectedPin: string | null;
	readonly actions: readonly AppearanceIssueAction[];
};

export type RepairedIssueEntry = {
	readonly id: string;
	readonly finishKey: FinishKey;
	readonly finishName: string;
	readonly code: AppearanceIssueCode;
	readonly role: MapRole | null;
	readonly action: string;
	readonly history: 'none' | 'authored';
};

export type AppearanceIssuesHost = {
	readonly envelope: () => ProjectEnvelope | null;
	readonly targetAnalysis?: () => TargetAnalysis | undefined;
	/** Exact-byte storage recovery (zero history entries). */
	readonly repairAsset?: (
		assetId: string,
		bytes: Uint8Array,
		expectedPin: string,
		signal?: AbortSignal,
	) => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
	/** Invalidate cached GPU/store views for one project asset and trigger Stage re-acquire. */
	readonly invalidateAndReloadAsset?: (assetId: string) => void;
	/** Retry all failed textures on Stage and inspection preview. */
	readonly retryTextures?: () => void;
	/** How long a Retry or Relink confirmation may hold progress. */
	readonly retryWindowMs?: number;
	/** A target key in the creator's terms, never a serialized key. */
	readonly targetPlace?: (targetKey: string) => string;
};

type Bucket = {
	readonly assetId: string | null;
	readonly targetKey: string | null;
	pin: string | null;
	readonly finishKeys: Set<FinishKey>;
	readonly finishNames: Map<FinishKey, string>;
	readonly codes: Set<AppearanceIssueCode>;
	readonly roles: Set<MapRole>;
	readonly sources: Set<'static' | 'runtime'>;
	readonly affected: Set<string>;
	readonly associations: Map<string, AppearanceIssueAssociation>;
	readonly metricBasisTargets: Set<string>;
	hasMetricBasis: boolean;
};

function sortRoles(roles: Iterable<MapRole>): MapRole[] {
	const present = new Set(roles);
	return ROLE_ORDER.filter((role) => present.has(role));
}

/** The roles this exact incident target currently names, never another Finish's. */
export function issueRolesForTarget(
	issue: Pick<AppearanceIssue, 'associations' | 'role'>,
	targetKey: string,
): readonly MapRole[] {
	const roles = issue.associations
		.filter((association) => association.targetKey === targetKey && association.role !== null)
		.map((association) => association.role!);
	return roles.length === 0 ? (issue.role === null ? [] : [issue.role]) : sortRoles(roles);
}

export function createAppearanceIssues(host: AppearanceIssuesHost) {
	// Runtime outcomes keyed by targetKey (`entity:<id>` | `surface:<key>`).
	const runtimeByTarget = new Map<string, FinishTargetOutcome>();
	// The newest request/view generation accepted per target. A slower outcome
	// stamped by an older acquisition is superseded work, not a new diagnosis.
	const latestOutcomeGeneration = new Map<string, number>();
	let runtimeVersion = $state(0);
	// The latest outcome for a target may preserve an older failed incident while
	// still reporting budget pressure; keep that signal separately.
	let budgetPressure = $state.raw<ReadonlySet<string>>(new Set());
	let repairGeneration = 0;
	const repairControllers = new Set<AbortController>();

	// Session-owned fix list for *Repaired (…)*. Never serialized.
	let repairedList = $state.raw<readonly RepairedIssueEntry[]>([]);
	// Authored entries whose issue came back (Undo). Dropped for good: a later Redo
	// re-applies the edit but does not resurrect the entry; only a new fix notes it.
	const droppedAuthored = new Set<string>();

	const retrying = createRetryLedger({ windowMs: host.retryWindowMs });
	const confirmation = createRelinkConfirmation({ windowMs: host.retryWindowMs });
	// Relink is in flight for these issue ids; the action reads progress while the
	// saved-base route validates and swaps the exact bytes.
	let repairing = $state.raw<ReadonlySet<string>>(new Set());

	// Inline refusal message for the last failed Relink / repair action, keyed by issue id.
	let refusal = $state.raw<{ readonly issueId: string; readonly message: string } | null>(null);

	function recordOutcome(
		input: Omit<FinishTargetOutcome, 'requestGeneration'> & {
			readonly requestGeneration?: number;
		},
	): void {
		const outcome: FinishTargetOutcome = {
			...input,
			requestGeneration: input.requestGeneration ?? beginFinishOutcomeRequest(),
		};
		const accepted = latestOutcomeGeneration.get(outcome.targetKey);
		if (accepted !== undefined && outcome.requestGeneration < accepted) return;
		latestOutcomeGeneration.set(outcome.targetKey, outcome.requestGeneration);
		setBudgetPressure(outcome.targetKey, outcome.state === 'budget');
		if (outcome.state === 'failed' || outcome.state === 'budget') {
			confirmation.pause(outcome.targetKey);
		}
		if (outcome.state !== 'pending') retrying.settle(outcome.targetKey);
		const previous = runtimeByTarget.get(outcome.targetKey);
		// Re-acquiring the same Finish is not a resolution: a genuine failure
		// stays until a current draw reports ready or a newer typed failure
		// replaces its reason. Pending and budget outcomes never overwrite it.
		const preservesFailure =
			(outcome.state === 'pending' || outcome.state === 'budget') &&
			previous?.state === 'failed' &&
			previous.finishKey === outcome.finishKey;
		if (
			!preservesFailure &&
			previous !== undefined &&
			previous.finishKey === outcome.finishKey &&
			previous.state === outcome.state &&
			previous.issues.length === outcome.issues.length &&
			previous.issues.every(
				(issue, index) =>
					issue.code === outcome.issues[index]?.code &&
					issue.role === outcome.issues[index]?.role &&
					issue.phase === outcome.issues[index]?.phase &&
					issue.httpStatus === outcome.issues[index]?.httpStatus &&
					issue.uri === outcome.issues[index]?.uri &&
					issue.pin === outcome.issues[index]?.pin &&
					issue.message === outcome.issues[index]?.message,
			) &&
			[...(previous.sampledPins ?? [])].join('|') === [...(outcome.sampledPins ?? [])].join('|')
		) {
			return;
		}
		if (!preservesFailure) {
			runtimeByTarget.set(outcome.targetKey, outcome);
			runtimeVersion += 1;
		}
		confirmation.reconcile((issue, targetKey) => targetStillNamesIssue(issue, targetKey));
		for (const issue of confirmation.settle(outcome.targetKey, {
			requestGeneration: outcome.requestGeneration,
			state: outcome.state,
			sampledPins: outcome.sampledPins ?? [],
			stillBound: (candidate) => targetStillNamesIssue(candidate, outcome.targetKey),
		})) {
			noteRelinkConfirmed(issue);
		}
	}

	function setBudgetPressure(targetKey: string, pressured: boolean): void {
		if (budgetPressure.has(targetKey) === pressured) return;
		const next = new Set(budgetPressure);
		if (pressured) next.add(targetKey);
		else next.delete(targetKey);
		budgetPressure = next;
	}

	function noteRelinkConfirmed(issue: RelinkIssue): void {
		noteRepaired({
			finishKey: issue.finishKey,
			finishName: issue.finishName,
			code: issue.code,
			role: issue.role,
			assetId: issue.assetId,
			pin: issue.pin,
			action: 'relinked',
			history: 'none',
		});
	}

	/** Whether one target still samples the incident's pinned binding in the accepted Scene. */
	function targetStillNamesIssue(issue: RelinkIssue, targetKey: string): boolean {
		const envelope = host.envelope();
		if (envelope === null) return false;
		for (const association of issue.associations) {
			if (association.targetKey !== targetKey) continue;
			if (association.role === null || association.assetId === null) continue;
			if (!association.finishKey.startsWith('project:')) continue;
			const ref = finishRefOfKey(association.finishKey);
			if (ref === null || ref === 'model-own') continue;
			const inspection = inspectFinish(envelope, ref);
			if (inspection === null || !inspection.users.some((user) => user.key === targetKey)) continue;
			const currentAsset = assetIdForFinishRole(envelope, association.finishKey, association.role);
			if (currentAsset !== association.assetId) continue;
			const currentPin = pinForAsset(envelope, currentAsset).pin;
			if (association.pin !== null && currentPin !== null && currentPin !== association.pin)
				continue;
			return true;
		}
		return false;
	}

	function clearTargetOutcome(targetKey: string): void {
		retrying.settle(targetKey);
		confirmation.pause(targetKey);
		latestOutcomeGeneration.delete(targetKey);
		if (runtimeByTarget.delete(targetKey)) runtimeVersion += 1;
	}

	function cancelRepairs(): void {
		repairGeneration += 1;
		for (const controller of repairControllers) controller.abort();
		repairControllers.clear();
	}

	function reset(): void {
		cancelRepairs();
		runtimeByTarget.clear();
		latestOutcomeGeneration.clear();
		budgetPressure = new Set();
		runtimeVersion += 1;
		repairedList = [];
		droppedAuthored.clear();
		refusal = null;
		repairing = new Set();
		confirmation.clear();
		retrying.clear();
	}

	/** Compute the merged open issues for the current accepted revision + runtime outcomes. */
	const openIssues = $derived.by((): readonly AppearanceIssue[] => {
		// Subscribe to runtime outcome changes.
		void runtimeVersion;
		const envelope = host.envelope();
		if (envelope === null) return [];
		const targetAnalysis = host.targetAnalysis?.();
		const keys = activeFinishKeys(envelope);

		const buckets = new Map<string, Bucket>();
		const usersByFinish = new Map<FinishKey, readonly InspectedFinishUser[]>();
		const nameByFinish = new Map<FinishKey, string>();

		function bucketFor(input: {
			readonly finishKey: FinishKey;
			readonly finishName: string;
			readonly code: AppearanceIssueCode;
			readonly role: MapRole | null;
			readonly source: 'static' | 'runtime';
			readonly assetId: string | null;
			readonly pin: string | null;
			readonly targetKey?: string | null;
		}): Bucket {
			const id = incidentKey(input);
			let bucket = buckets.get(id);
			if (bucket === undefined) {
				bucket = {
					assetId: input.assetId,
					targetKey: input.targetKey ?? null,
					pin: input.pin,
					finishKeys: new Set(),
					finishNames: new Map(),
					codes: new Set(),
					roles: new Set(),
					sources: new Set(),
					affected: new Set(),
					associations: new Map(),
					metricBasisTargets: new Set(),
					hasMetricBasis: false,
				};
				buckets.set(id, bucket);
			}
			bucket.finishKeys.add(input.finishKey);
			bucket.finishNames.set(input.finishKey, input.finishName);
			bucket.codes.add(input.code);
			if (input.role !== null) bucket.roles.add(input.role);
			bucket.sources.add(input.source);
			if (bucket.pin === null && input.pin !== null) bucket.pin = input.pin;
			return bucket;
		}

		function associate(input: {
			readonly bucket: Bucket;
			readonly finishKey: FinishKey;
			readonly finishName: string;
			readonly targetKey: string;
			readonly role: MapRole | null;
			readonly assetId: string | null;
			readonly pin: string | null;
		}): void {
			const key = JSON.stringify([
				input.finishKey,
				input.targetKey,
				input.role,
				input.assetId,
				input.pin,
			]);
			if (input.bucket.associations.has(key)) return;
			input.bucket.associations.set(key, {
				finishKey: input.finishKey,
				finishName: input.finishName,
				targetKey: input.targetKey,
				role: input.role,
				assetId: input.assetId,
				pin: input.pin,
			});
		}

		for (const finishKey of keys) {
			const ref = finishRefOfKey(finishKey);
			if (ref === null || ref === 'model-own') continue;
			const inspection = inspectFinish(
				envelope,
				ref,
				targetAnalysis === undefined ? {} : { analysis: targetAnalysis },
			);
			if (inspection === null) continue;
			usersByFinish.set(finishKey, inspection.users);
			nameByFinish.set(finishKey, inspection.name);

			const userBySubject = new Map<string, InspectedFinishUser>();
			for (const user of inspection.users) {
				userBySubject.set(analysisSubjectOf(user), user);
			}

			function usersForTarget(target: string): InspectedFinishUser[] {
				const direct = userBySubject.get(target);
				if (direct !== undefined) return [direct];
				// `missing-uv` names `<analysis subject>#<draw key>`; the Card target
				// is the analysis subject. Match the subject boundary, never a prefix
				// of another entity id.
				for (const [subject, user] of userBySubject) {
					if (target === subject || target.startsWith(`${subject}#`)) return [user];
				}
				return [];
			}

			for (const issue of inspection.issues) {
				if (!STATIC_REPAIR_CODES.has(issue.code)) continue;
				const code = issue.code as AppearanceIssueCode;
				const role = issue.role ?? null;
				const contentIncident = isAssetContentIncident(code);
				const affectedUsers: InspectedFinishUser[] =
					issue.target !== undefined
						? usersForTarget(issue.target)
						: contentIncident
							? [...inspection.users]
							: [];
				if (affectedUsers.length === 0) continue;

				const assetId = assetIdForFinishRole(envelope, finishKey, role);
				const pin = pinForAsset(envelope, assetId).pin;
				const targetKey = contentIncident ? null : affectedUsers[0]!.key;
				const bucket = bucketFor({
					finishKey,
					finishName: inspection.name,
					code,
					role,
					source: 'static',
					assetId,
					pin,
					targetKey,
				});
				// A qualification failure names one role on one target. Only a byte
				// failure may inherit every role that samples the same asset.
				const staticRoles = contentIncident
					? associatedRoles(envelope, finishKey, assetId, role)
					: role === null
						? []
						: [role];
				for (const associated of staticRoles) {
					bucket.roles.add(associated);
				}
				const associations = staticRoles.length === 0 ? [role] : staticRoles;
				for (const user of contentIncident ? affectedUsers : [affectedUsers[0]!]) {
					bucket.affected.add(user.key);
					for (const associated of associations) {
						associate({
							bucket,
							finishKey,
							finishName: inspection.name,
							targetKey: user.key,
							role: associated,
							assetId,
							pin,
						});
					}
					if (user.kind === 'surface') {
						bucket.hasMetricBasis = true;
						bucket.metricBasisTargets.add(user.key);
					} else if (targetAnalysis !== undefined) {
						const facts = targetAnalysis([
							{
								subject: analysisSubjectOf(user),
								domain: 'scene',
								entityId: user.entityId,
								expectedGeometryRevision: envelope.units.scene.header.contentRevision,
							},
						]);
						if (facts?.[0]?.metricBasis !== undefined) {
							bucket.hasMetricBasis = true;
							bucket.metricBasisTargets.add(user.key);
						}
					}
				}
			}
		}

		// Merge runtime failures — strictly for failing targets that still use that Finish.
		for (const outcome of runtimeByTarget.values()) {
			if (outcome.state !== 'failed') continue;
			const finishKey = canonicalFinishKey(envelope, outcome.finishKey);
			const users = usersByFinish.get(finishKey);
			if (users === undefined || !users.some((user) => user.key === outcome.targetKey)) continue;
			const finishName = nameByFinish.get(finishKey) ?? finishKey;
			for (const viewIssue of outcome.issues) {
				const code = classifyRuntimeFailure(viewIssue);
				if (code === null) continue;
				const role: MapRole | null = viewIssue.role ?? null;
				const uriAssetId = viewIssue.uri
					? (PROJECT_ASSET_URI.exec(viewIssue.uri)?.[1] ?? null)
					: null;
				const assetId = uriAssetId ?? assetIdForFinishRole(envelope, finishKey, role);
				// A failure whose current binding no longer names that asset (or pin)
				// is obsolete: a replacement or removal already answered it.
				if (role !== null && finishKey.startsWith('project:')) {
					const currentAsset = assetIdForFinishRole(envelope, finishKey, role);
					if (currentAsset !== assetId) continue;
					const currentPin = pinForAsset(envelope, currentAsset).pin;
					if (viewIssue.pin !== undefined && currentPin !== null && viewIssue.pin !== currentPin)
						continue;
				}
				const pin = viewIssue.pin ?? pinForAsset(envelope, assetId).pin;
				const bucket = bucketFor({
					finishKey,
					finishName,
					code,
					role,
					source: 'runtime',
					assetId,
					pin,
				});
				const runtimeRoles = associatedRoles(envelope, finishKey, assetId, role);
				for (const associated of runtimeRoles) {
					bucket.roles.add(associated);
				}
				for (const associated of runtimeRoles.length === 0 ? [role] : runtimeRoles) {
					associate({
						bucket,
						finishKey,
						finishName,
						targetKey: outcome.targetKey,
						role: associated,
						assetId,
						pin,
					});
				}
				bucket.affected.add(outcome.targetKey);
			}
		}

		function associatedRoles(
			envelope: ProjectEnvelope,
			finishKey: FinishKey,
			assetId: string | null,
			primary: MapRole | null,
		): readonly MapRole[] {
			if (assetId === null) return primary === null ? [] : [primary];
			const roles = ROLE_ORDER.filter(
				(role) => assetIdForFinishRole(envelope, finishKey, role) === assetId,
			);
			if (roles.length > 0) return roles;
			return primary === null ? [] : [primary];
		}

		const result: AppearanceIssue[] = [];
		for (const [, bucket] of buckets) {
			if (bucket.affected.size === 0) continue;
			const finishKeys = [...bucket.finishKeys].sort();
			const finishKey = finishKeys[0]!;
			const finishNames = finishKeys.map((key) => bucket.finishNames.get(key) ?? key);
			const roles = sortRoles(bucket.roles);
			const code = primaryIncidentCode(bucket.codes);
			if (code === null) continue;
			const role = roles[0] ?? null;
			const pinInfo = pinForAsset(envelope, bucket.assetId);
			const copy = issueCopy(code, role);
			const affected = [...bucket.affected];
			const associations = [...bucket.associations.values()];
			const places = [
				...new Set(affected.map((targetKey) => host.targetPlace?.(targetKey) ?? 'Surface')),
			];
			result.push({
				id: incidentKey({
					assetId: bucket.assetId,
					pin: bucket.pin,
					finishKey,
					code,
					role,
					targetKey: bucket.targetKey,
				}),
				finishKey,
				finishName: bucket.finishNames.get(finishKey) ?? finishKey,
				finishKeys,
				finishNames,
				code,
				role,
				roles,
				source: bucket.sources.has('runtime') ? 'runtime' : 'static',
				affected,
				places,
				associations,
				metricBasisTargets: [...bucket.metricBasisTargets],
				title: copy.title,
				text: copy.text,
				file: pinInfo.file,
				assetId: bucket.assetId,
				pin: bucket.pin ?? pinInfo.pin,
				expectedPin: pinInfo.pin ?? bucket.pin,
				actions: actionsForIssue({
					code,
					role,
					roles: bucket.roles.size === 0 ? undefined : [...bucket.roles],
					hasPin: pinInfo.pin !== null || bucket.pin !== null,
					hasMetricBasis: bucket.hasMetricBasis,
				}),
			});
		}
		return result;
	});

	/** Visible *Repaired (…)* list: drops `history: 'authored'` entries whose issue is open again. */
	const repaired = $derived.by((): readonly RepairedIssueEntry[] => {
		const openIds = new Set(openIssues.map((issue) => issue.id));
		for (const entry of repairedList) {
			if (entry.history === 'authored' && openIds.has(entry.id)) droppedAuthored.add(entry.id);
		}
		return repairedList.filter(
			(entry) => entry.history === 'none' || !droppedAuthored.has(entry.id),
		);
	});

	/** Union of all open issues' affected targets (drives the Stage amber hatch layer). */
	const hatchedTargets = $derived.by((): ReadonlySet<string> => {
		const set = new Set<string>();
		for (const issue of openIssues) {
			for (const targetKey of issue.affected) set.add(targetKey);
		}
		return set;
	});

	/** Targets currently in texture-budget state (not an issue; drives readiness line). */
	const budgetTargets = $derived.by((): ReadonlySet<string> => {
		const envelope = host.envelope();
		const active = envelope === null ? null : activeTargetKeys(envelope);
		const set = new Set<string>();
		for (const targetKey of budgetPressure) {
			// A removed or replaced target is untracked, even if its old outcome is
			// still held for a later matching draw.
			if (active === null || active.has(targetKey)) set.add(targetKey);
		}
		return set;
	});

	function noteRepaired(entry: {
		readonly finishKey: FinishKey;
		readonly finishName: string;
		readonly code: AppearanceIssueCode;
		readonly role: MapRole | null;
		readonly action: string;
		readonly history: 'none' | 'authored';
		readonly assetId?: string | null;
		readonly pin?: string | null;
		readonly targetKey?: string | null;
	}): void {
		const envelope = host.envelope();
		const pin =
			entry.pin ?? (envelope === null ? null : pinForAsset(envelope, entry.assetId ?? null).pin);
		const id = incidentKey({
			assetId: entry.assetId ?? null,
			pin,
			finishKey: entry.finishKey,
			code: entry.code,
			role: entry.role,
			targetKey: entry.targetKey ?? null,
		});
		droppedAuthored.delete(id);
		const { assetId: _assetId, pin: _pin, targetKey: _targetKey, ...record } = entry;
		repairedList = [...repairedList.filter((item) => item.id !== id), { id, ...record }];
		if (refusal?.issueId === id) refusal = null;
	}

	function issuesForTarget(targetKey: string): readonly AppearanceIssue[] {
		return openIssues.filter((issue) => issue.affected.includes(targetKey));
	}

	/** Action copy scoped to one target's authoritative roles, not the whole asset. */
	function actionsForTarget(
		issue: AppearanceIssue,
		targetKey: string,
	): readonly AppearanceIssueAction[] {
		const roles = issueRolesForTarget(issue, targetKey);
		return actionsForIssue({
			code: issue.code,
			role: roles[0] ?? issue.role,
			roles,
			hasPin: issue.expectedPin !== null || issue.pin !== null,
			hasMetricBasis: isAssetContentIncident(issue.code)
				? issue.metricBasisTargets.length === 0 || issue.metricBasisTargets.includes(targetKey)
				: issue.metricBasisTargets.includes(targetKey),
		});
	}

	function hasIssuesForTarget(targetKey: string): boolean {
		return hatchedTargets.has(targetKey);
	}

	function refusalFor(issueId: string): string | null {
		return refusal?.issueId === issueId ? refusal.message : null;
	}

	function setRefusal(issueId: string, message: string | null): void {
		refusal = message === null ? null : { issueId, message };
	}

	async function relink(
		issue: AppearanceIssue,
		file: File,
		signal?: AbortSignal,
	): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
		if (issue.assetId === null || issue.expectedPin === null || host.repairAsset === undefined) {
			const message = 'Exact-byte relink is unavailable for this image.';
			refusal = { issueId: issue.id, message };
			return { ok: false, message };
		}
		repairing = new Set(repairing).add(issue.id);
		const generation = repairGeneration;
		const controller = new AbortController();
		repairControllers.add(controller);
		const abort = () => controller.abort();
		if (signal?.aborted) abort();
		else signal?.addEventListener('abort', abort, { once: true });
		const cancelled = () => controller.signal.aborted || generation !== repairGeneration;
		let outcome: Awaited<ReturnType<NonNullable<AppearanceIssuesHost['repairAsset']>>>;
		try {
			const bytes = new Uint8Array(await file.arrayBuffer());
			if (cancelled()) return { ok: false, message: 'Repair was cancelled.' };
			outcome = await host.repairAsset(issue.assetId, bytes, issue.expectedPin, controller.signal);
			if (cancelled()) return { ok: false, message: 'Repair was cancelled.' };
		} catch (error) {
			if (cancelled()) return { ok: false, message: 'Repair was cancelled.' };
			const message = error instanceof Error ? error.message : 'Could not read that file.';
			refusal = { issueId: issue.id, message };
			return { ok: false, message };
		} finally {
			repairControllers.delete(controller);
			const rest = new Set(repairing);
			rest.delete(issue.id);
			repairing = rest;
			signal?.removeEventListener('abort', abort);
		}
		if (!outcome.ok) {
			refusal = { issueId: issue.id, message: outcome.message };
			return outcome;
		}
		refusal = null;
		// The bytes are acknowledged; the incident is not repaired until every
		// affected target draws the repaired pin successfully.
		confirmation.begin(issue, issue.affected, beginFinishOutcomeRequest());
		host.invalidateAndReloadAsset?.(issue.assetId);
		return { ok: true };
	}

	/**
	 * Re-acquire the failing image. The incident is kept: only the fresh draw
	 * outcome of each affected target clears or replaces it.
	 */
	function retry(issue: AppearanceIssue): void {
		refusal = null;
		retrying.begin(issue.id, issue.affected);
		if (issue.assetId !== null) {
			host.invalidateAndReloadAsset?.(issue.assetId);
		} else {
			host.retryTextures?.();
		}
	}

	return {
		/** The accepted envelope the issues were computed against (for labels). */
		envelope: (): ProjectEnvelope | null => host.envelope(),
		get open(): readonly AppearanceIssue[] {
			return openIssues;
		},
		get repaired(): readonly RepairedIssueEntry[] {
			return repaired;
		},
		get count(): number {
			return openIssues.length;
		},
		get any(): boolean {
			return openIssues.length > 0 || repaired.length > 0;
		},
		get hatchedTargets(): ReadonlySet<string> {
			return hatchedTargets;
		},
		get budgetTargets(): ReadonlySet<string> {
			return budgetTargets;
		},
		recordOutcome,
		clearTargetOutcome,
		issuesForTarget,
		actionsForTarget,
		hasIssuesForTarget,
		isRetrying: retrying.has,
		isRepairing: (issueId: string): boolean => repairing.has(issueId),
		isRecovering: (issueId: string): boolean => confirmation.has(issueId),
		refusalFor,
		setRefusal,
		noteRepaired,
		relink,
		retry,
		cancelRepairs,
		reset,
	};
}

export type AppearanceIssuesService = ReturnType<typeof createAppearanceIssues>;
