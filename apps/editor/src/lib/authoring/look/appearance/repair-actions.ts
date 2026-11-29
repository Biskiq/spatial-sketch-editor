/**
 * The one bridge from an Appearance incident action to the Finish Card and
 * image flow. It keeps authored repairs as single Card edits and exact-byte
 * Relink on the session-owned storage route.
 */
import type { LocalImage, MapRole } from '@portfolio/project-model/materials';
import { surfaceKey } from '@portfolio/layout-core/plan';
import { repairRoleMappingEdits } from '../finish-editor.svelte';
import type { FinishCard, FinishCardTarget } from '../finish-card.svelte';
import type { ImageWriteContext } from '../finish-authoring-contract';
import type { FinishImageFlow, FinishImageOutcome } from '../finish-image.svelte';
import {
	issueRolesForTarget,
	type AppearanceIssue,
	type AppearanceIssueActionKind,
	type AppearanceIssuesService,
} from '../appearance-issues.svelte';

export function createAppearanceRepairActions(input: {
	readonly card: () => FinishCard;
	readonly issues: AppearanceIssuesService;
	readonly imageFlow: Pick<FinishImageFlow, 'begin'>;
	readonly captureImageWrite: () => ImageWriteContext | null;
	readonly imageWriteIsCurrent: (context: ImageWriteContext) => boolean;
	readonly onNotice: (message: string) => void;
}) {
	async function run(
		issue: AppearanceIssue,
		kind: AppearanceIssueActionKind,
		target: FinishCardTarget,
		file?: File,
	): Promise<boolean> {
		const { card, issues } = input;
		const cardApi = card();
		if (kind === 'retry') {
			issues.retry(issue);
			return true;
		}
		if (kind === 'relink') {
			if (file === undefined) return false;
			const outcome = await issues.relink(issue, file);
			if (outcome.ok) input.onNotice(`Relinked ${issue.file ?? 'image'}`);
			return outcome.ok;
		}
		if (kind === 'replace') {
			if (file === undefined) return false;
			const targetKey =
				target.kind === 'entity'
					? `entity:${target.entityId}`
					: `surface:${surfaceKey(target.surface)}`;
			const rolesForTarget = targetKey === null ? [] : issueRolesForTarget(issue, targetKey);
			const role = rolesForTarget[0] ?? issue.role ?? 'color';
			const roles = rolesForTarget.length === 0 ? [role] : rolesForTarget;
			const affected =
				issue.assetId === null
					? undefined
					: { assetId: issue.assetId, pin: issue.pin ?? issue.expectedPin };
			const association = issue.associations.find(
				(candidate) => candidate.targetKey === targetKey && candidate.role === role,
			);
			let outcome: FinishImageOutcome;
			if (roles.length === 1 && role === 'color' && target.kind === 'entity') {
				// An object's colour image: S4's own replace, with its tint rule.
				outcome = await cardApi.replaceImage(target, file, {
					affected,
					releaseOld: true,
				});
			} else {
				// Any other role, or a surface: the S4 import, then one E4 patch that
				// binds the image to exactly this role and registers its pin.
				const context = input.captureImageWrite();
				if (context === null) {
					issues.setRefusal(issue.id, 'The Stage is still opening.');
					return false;
				}
				outcome = await input.imageFlow.begin(file, async (image, warning) => {
					if (!input.imageWriteIsCurrent(context)) return { kind: 'no-op' };
					if (
						await cardApi.replaceRoleImages(target, roles, image, {
							affected,
							releaseOld: true,
						})
					) {
						if (warning !== null) input.onNotice(warning);
						return { kind: 'accepted' };
					}
					return {
						kind: 'refused',
						message: cardApi.refusalFor(target) ?? 'The image was not replaced.',
					};
				});
			}
			if (outcome.kind !== 'accepted') {
				issues.setRefusal(issue.id, outcome.message ?? 'The image was not replaced.');
				return false;
			}
			issues.noteRepaired({
				finishKey: association?.finishKey ?? issue.finishKey,
				finishName: association?.finishName ?? issue.finishName,
				code: issue.code,
				role: association?.role ?? issue.role,
				assetId: association?.assetId ?? issue.assetId,
				pin: association?.pin ?? issue.pin,
				action: 'replaced image',
				history: 'authored',
			});
			return true;
		}
		if (kind === 'disable-role') {
			const targetKey =
				target.kind === 'entity'
					? `entity:${target.entityId}`
					: `surface:${surfaceKey(target.surface)}`;
			const rolesForTarget = targetKey === null ? [] : issueRolesForTarget(issue, targetKey);
			const role = rolesForTarget[0] ?? issue.role ?? 'color';
			const roles = rolesForTarget.length === 0 ? [role] : rolesForTarget;
			const affected =
				issue.assetId === null
					? undefined
					: { assetId: issue.assetId, pin: issue.pin ?? issue.expectedPin };
			const association = issue.associations.find(
				(candidate) => candidate.targetKey === targetKey && candidate.role === role,
			);
			let ok = false;
			if (roles.length === 1 && role === 'color') {
				ok = await cardApi.setColourMode(target, 'painted', {
					affected,
					releaseOld: true,
				});
			} else {
				ok = await cardApi.disableRoleImages(target, roles, { affected });
			}
			if (ok) {
				issues.noteRepaired({
					finishKey: association?.finishKey ?? issue.finishKey,
					finishName: association?.finishName ?? issue.finishName,
					code: issue.code,
					role: association?.role ?? issue.role,
					assetId: association?.assetId ?? issue.assetId,
					pin: association?.pin ?? issue.pin,
					action:
						role === 'color' && roles.length === 1
							? 'used colour instead'
							: `turned off ${roles.join(', ')}`,
					history: 'authored',
				});
			}
			return ok;
		}
		if (kind === 'uv0' || kind === 'surface-mapping') {
			const mappingKind = kind === 'uv0' ? 'uv0' : 'surface';
			const targetKey =
				target.kind === 'entity'
					? `entity:${target.entityId}`
					: `surface:${surfaceKey(target.surface)}`;
			const rolesForTarget = issueRolesForTarget(issue, targetKey);
			const role = rolesForTarget[0] ?? issue.role;
			const association = issue.associations.find(
				(candidate) => candidate.targetKey === targetKey && candidate.role === role,
			);
			let unwritable: string | null = null;
			const ok = await cardApi.edit(target, (source, recipes, inspected) => {
				const images: Partial<Record<MapRole, LocalImage>> = {};
				for (const candidate of [
					'color',
					'normal',
					'roughness',
					'metalness',
					'occlusion',
				] as const) {
					const resolved = inspected.images[candidate];
					if (resolved !== undefined) images[candidate] = resolved.image;
				}
				const repair = repairRoleMappingEdits(source, recipes, role, mappingKind, {
					isModel: inspected.entityKind === 'model',
					images,
				});
				if (repair.kind === 'refusal') {
					unwritable = repair.message;
					return [];
				}
				if (repair.edits.length === 0) {
					unwritable =
						kind === 'uv0'
							? 'This map already uses UV set 0, which this object does not provide.'
							: 'This map already uses surface mapping.';
				}
				return repair.edits;
			});
			if (unwritable !== null) {
				issues.setRefusal(issue.id, unwritable);
				return false;
			}
			if (ok) {
				issues.noteRepaired({
					finishKey: association?.finishKey ?? issue.finishKey,
					finishName: association?.finishName ?? issue.finishName,
					code: issue.code,
					role: association?.role ?? role,
					assetId: association?.assetId ?? issue.assetId,
					pin: association?.pin ?? issue.pin,
					targetKey,
					action: kind === 'uv0' ? 'UV set 0' : 'surface mapping',
					history: 'authored',
				});
			}
			return ok;
		}
		return false;
	}

	return { run };
}
