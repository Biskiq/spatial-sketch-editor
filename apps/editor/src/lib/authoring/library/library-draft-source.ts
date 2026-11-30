/**
 * One verified dependency reader for a saved item's draft.
 *
 * Private bytes come from the owner-only image route and are re-hashed,
 * re-length-checked and MIME-checked before any decode; a shipped dependency is
 * the frozen catalogue path the editor itself serves. Neither reads a project
 * asset, a storage key or the source item's object.
 */
import { imageSha256 } from '$lib/render/artwork/image-digest';
import type { MaterialLibraryImageDependency } from '@portfolio/project-model/library';
import type { MaterialLibraryClient } from '../adapters/scene/library/material-client';
import type { DraftTargets } from '../materials/material-set';
import type { LibraryDraftImageSource } from './library-draft';
import type { LibraryTarget } from './library-target';

export function draftImageSource(
	client: MaterialLibraryClient,
	summary: { readonly id: string; readonly contentId: string },
	dependency: MaterialLibraryImageDependency,
): LibraryDraftImageSource {
	const verify = (bytes: Uint8Array, mime: string): Uint8Array => {
		if (bytes.byteLength !== dependency.byteSize) {
			throw new Error('That saved material image is the wrong length.');
		}
		if (mime !== dependency.mime) {
			throw new Error('That saved material image is not the admitted kind.');
		}
		return bytes;
	};
	return {
		hash: dependency.hash,
		mime: dependency.mime,
		length: dependency.byteSize,
		async read(readSignal?: AbortSignal): Promise<Uint8Array> {
			if (dependency.source.kind === 'shipped') {
				const response = await fetch(dependency.source.uri, {
					signal: readSignal ?? null,
					credentials: 'same-origin',
				});
				if (!response.ok) throw new Error('That saved material image is unavailable.');
				const mime = response.headers.get('content-type')?.split(';', 1)[0]?.trim() ?? '';
				const bytes = verify(new Uint8Array(await response.arrayBuffer()), mime);
				if (`sha256-${await imageSha256(bytes)}` !== dependency.hash) {
					throw new Error('That saved material image does not match its digest.');
				}
				return bytes;
			}
			const fetched = await client.image(summary, dependency.hash, readSignal);
			const bytes = verify(fetched.bytes, fetched.mime);
			if (`sha256-${await imageSha256(bytes)}` !== dependency.hash) {
				throw new Error('That saved material image does not match its digest.');
			}
			return bytes;
		},
	};
}

/** The targets a transfer addresses for one requalified Library target. */
export function targetsOf(target: LibraryTarget): DraftTargets {
	return target.kind === 'entity'
		? { entityIds: [target.entityId], surfaces: [] }
		: { entityIds: [], surfaces: [target.surface] };
}
