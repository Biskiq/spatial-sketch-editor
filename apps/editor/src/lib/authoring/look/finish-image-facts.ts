/** Image identity and display facts shared by Finish inspection and repair. */
import {
	shippedImage,
	shippedImageIndex,
	type LocalImage,
} from '@portfolio/project-model/materials';

export function imageFileOf(binding: { readonly image: unknown } | undefined): string {
	if (!binding || binding.image == null) return '';
	const img = binding.image;
	if (typeof img === 'string') {
		const resolved = shippedImageIndex().byHash(img as `sha256-${string}`);
		if (resolved && 'shipped' in resolved.source) {
			const info = shippedImage(resolved.source.shipped);
			if (info?.uri) return info.uri.replace(/^\/textures\//, '');
			return resolved.source.shipped;
		}
		return img.slice(0, 16);
	}
	if (
		typeof img === 'object' &&
		'shipped' in img &&
		typeof (img as { shipped: unknown }).shipped === 'string'
	) {
		const id = (img as { shipped: string }).shipped;
		const info = shippedImage(id);
		if (info?.uri) return info.uri.replace(/^\/textures\//, '');
		return id;
	}
	if (
		typeof img === 'object' &&
		'textureId' in img &&
		typeof (img as { textureId: unknown }).textureId === 'string'
	) {
		return (img as { textureId: string }).textureId;
	}
	return '';
}

export function imageIdentityOf(binding: { readonly image: unknown } | undefined): string | null {
	if (!binding || binding.image == null) return null;
	const img = binding.image;
	if (typeof img === 'string') return `hash:${img}`;
	if (
		typeof img === 'object' &&
		'shipped' in img &&
		typeof (img as { shipped: unknown }).shipped === 'string'
	) {
		return `shipped:${(img as { shipped: string }).shipped}`;
	}
	if (
		typeof img === 'object' &&
		'textureId' in img &&
		typeof (img as { textureId: unknown }).textureId === 'string'
	) {
		return `texture:${(img as { textureId: string }).textureId}`;
	}
	return null;
}

/** A recipe image as the sparse override's addressable local/shipped source. */
export function localImageOf(image: unknown): LocalImage | null {
	if (typeof image === 'string') {
		const resolved = shippedImageIndex().byHash(image as `sha256-${string}`);
		if (resolved !== null && resolved !== undefined && 'shipped' in resolved.source) {
			return { shipped: resolved.source.shipped };
		}
		return null;
	}
	if (typeof image === 'object' && image !== null && 'shipped' in image) {
		const shipped = (image as { readonly shipped: unknown }).shipped;
		return typeof shipped === 'string' ? { shipped } : null;
	}
	if (typeof image === 'object' && image !== null && 'textureId' in image) {
		const textureId = (image as { readonly textureId: unknown }).textureId;
		return typeof textureId === 'string' ? { textureId } : null;
	}
	return null;
}
