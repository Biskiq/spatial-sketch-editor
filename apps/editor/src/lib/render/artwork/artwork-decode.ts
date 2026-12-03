import type { ArtworkImage } from '@portfolio/project-model/artwork';

export async function decodeArtworkBitmap(
	bytes: Uint8Array,
	mime: string,
	image: Pick<ArtworkImage, 'pixelWidth' | 'pixelHeight'>,
) {
	const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: mime }), {
		imageOrientation: 'from-image',
	});
	if (bitmap.width !== image.pixelWidth || bitmap.height !== image.pixelHeight) {
		bitmap.close();
		throw new Error('The decoded image dimensions do not match the file.');
	}
	return bitmap;
}

export async function verifyArtworkDecode(
	bytes: Uint8Array,
	mime: string,
	image: Pick<ArtworkImage, 'pixelWidth' | 'pixelHeight'>,
) {
	const bitmap = await decodeArtworkBitmap(bytes, mime, image);
	bitmap.close();
}
