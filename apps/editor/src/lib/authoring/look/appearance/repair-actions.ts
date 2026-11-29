/**
 * The one bridge from an Appearance incident action to the Finish Card and
 * image flow. It keeps authored repairs as single Card edits and exact-byte
 * Relink on the session-owned storage route.
 */
import type { LocalImage, MapRole } from '@portfolio/project-model/materials';
import { repairRoleMappingEdits } from '../finish-editor.svelte';
import type { FinishCard, FinishCardTarget } from '../finish-card.svelte';
import type { ImageWriteContext } from '../finish-authoring-contract';
import type { FinishImageFlow, FinishImageOutcome } from '../finish-image.svelte';
import type {
	AppearanceIssue,
	AppearanceIssueActionKind,
	AppearanceIssuesService,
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
			const role = issue.role ?? 'color';
			const roles = issue.roles.length === 0 ? [role] : issue.roles;
			let outcome: FinishImageOutcome;
			if (roles.length === 1 && role === 'color' && target.kind === 'entity') {
				// An object's colour image: S4's own replace, with its tint rule.
				outcome = await cardApi.replaceImage(target, file);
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
					if (await cardApi.replaceRoleImages(target, roles, image)) {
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
				finishKey: issue.finishKey,
				finishName: issue.finishName,
				code: issue.code,
				role: issue.role,
				assetId: issue.assetId,
				pin: issue.pin,
				action: 'replaced image',
				history: 'authored',
			});
			return true;
		}
		if (kind === 'disable-role') {
			const role = issue.role ?? 'color';
			const roles = issue.roles.length === 0 ? [role] : issue.roles;
			let ok = false;
			if (roles.length === 1 && role === 'color') {
				ok = await cardApi.setColourMode(target, 'painted');
			} else {
				ok = await cardApi.edit(target, () =>
					roles.map((entry) => ({ field: `maps.${entry}` as const, op: 'disable' as const })),
				);
			}
			if (ok) {
				issues.noteRepaired({
					finishKey: issue.finishKey,
					finishName: issue.finishName,
					code: issue.code,
					role: issue.role,
					assetId: issue.assetId,
					pin: issue.pin,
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
			let unwritable: string | null = null;
			const ok = await cardApi.edit(target, (source, recipes, inspected) => {
				const images: Partial<Record<MapRole, LocalImage>> = {};
				for (const role of ['color', 'normal', 'roughness', 'metalness', 'occlusion'] as const) {
					const resolved = inspected.images[role];
					if (resolved !== undefined) images[role] = resolved.image;
				}
				const repair = repairRoleMappingEdits(source, recipes, issue.role, mappingKind, {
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
					finishKey: issue.finishKey,
					finishName: issue.finishName,
					code: issue.code,
					role: issue.role,
					assetId: issue.assetId,
					pin: issue.pin,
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
