import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/** Seed a disposable copy through the normal authenticated project and Artwork UI. */
export async function seedGallery(page) {
	await page.getByRole('button', { name: 'New project', exact: true }).click();
	await page.locator('[data-canvas-host="stage"][data-phase="ready"]').waitFor({ timeout: 60_000 });
	const save = async () => {
		await page.getByRole('button', { name: /Save to Cloud|Save changes/ }).click();
		await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
	};
	await save();
	const uploads = await page.evaluate(() => {
		const canvas = document.createElement('canvas');
		const context = canvas.getContext('2d');
		const files = [];
		for (let index = 1; index < 40; index++) {
			canvas.width = 130;
			canvas.height = 90;
			context.fillStyle = `hsl(${index * 27}, 58%, 43%)`;
			context.fillRect(0, 0, canvas.width, canvas.height);
			context.fillStyle = '#f7e6aa';
			context.fillRect(15, 22, canvas.width - 30, 43);
			context.clearRect(index, 55, 1, 1);
			files.push(canvas.toDataURL('image/png').split(',')[1]);
		}
		return files;
	});
	const images = [
		{
			name: 'EXIF 6.jpg',
			mimeType: 'image/jpeg',
			buffer: await readFile(new URL('./fixtures/exif-orientation-6.jpg', import.meta.url)),
		},
		...uploads.map((encoded, index) => ({
			name: `Print ${index + 1}.png`,
			mimeType: 'image/png',
			buffer: Buffer.from(encoded, 'base64'),
		})),
	];
	const shelf = async () => {
		await page.locator('[data-world-library-key]').click();
		await page.locator('[data-library-kind=artwork]').click();
	};
	await shelf();
	const rows = page.locator('[data-library-artwork]');
	for (let attempt = 0; attempt < 3; attempt++) {
		const names = await rows.evaluateAll((nodes) => nodes.map((node) => node.querySelector('strong')?.textContent));
		const missing = images.filter(({ name }) => !names.includes(name));
		if (missing.length === 0) break;
		const chooser = page.waitForEvent('filechooser');
		await page.getByRole('button', { name: '+ Import artwork', exact: true }).click();
		await (await chooser).setFiles(missing);
		await save();
		await shelf();
	}
	assert.equal(await rows.count(), 40, 'The seeded project must have all 40 verified originals.');
	await page.getByRole('button', { name: 'EXIF 6.jpg Project artwork', exact: true }).click();
	await page.mouse.click(720, 505);
	await page.getByRole('button', { name: 'Artwork EXIF 6.jpg.' }).waitFor();
	await page.getByRole('button', { name: 'Experience', exact: true }).click();
	const intro = page.getByRole('button', { name: 'Got it', exact: true });
	if (await intro.isVisible()) await intro.click();
	await page.getByRole('button', { name: 'Capture', exact: true }).click();
	await page.locator('[data-head-preview-button][aria-disabled="false"]').waitFor();
	await save();
	await page.getByRole('button', { name: 'World', exact: true }).click();
	return page.url();
}
