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
		// A cutout original with a transparent centre (the mounted picking witness)
		// and a portrait original with four distinct quadrants (the oriented display
		// witness). Both are ordinary verified uploads, like every other artwork.
		canvas.width = 160;
		canvas.height = 110;
		context.clearRect(0, 0, 160, 110);
		context.fillStyle = '#17382d';
		context.fillRect(0, 0, 160, 110);
		context.clearRect(40, 25, 80, 60);
		context.fillStyle = '#e0b13a';
		context.fillRect(0, 0, 160, 22);
		context.fillStyle = '#c0392b';
		context.fillRect(0, 22, 40, 66);
		context.fillStyle = '#2d6cdf';
		context.fillRect(120, 22, 40, 66);
		context.fillStyle = '#2e9e5b';
		context.fillRect(40, 85, 80, 25);
		files[0] = canvas.toDataURL('image/png').split(',')[1];
		canvas.width = 90;
		canvas.height = 130;
		context.fillStyle = '#c0392b';
		context.fillRect(0, 0, 45, 65);
		context.fillStyle = '#2e9e5b';
		context.fillRect(45, 0, 45, 65);
		context.fillStyle = '#2d6cdf';
		context.fillRect(0, 65, 45, 65);
		context.fillStyle = '#e0b13a';
		context.fillRect(45, 65, 45, 65);
		files[1] = canvas.toDataURL('image/png').split(',')[1];
		return files;
	});
	const images = [
		{
			name: 'EXIF 6.jpg',
			mimeType: 'image/jpeg',
			buffer: await readFile(new URL('./fixtures/exif-orientation-6.jpg', import.meta.url)),
		},
		{
			name: 'Cutout window.png',
			mimeType: 'image/png',
			buffer: Buffer.from(uploads[0], 'base64'),
		},
		{
			name: 'Portrait quadrants.png',
			mimeType: 'image/png',
			buffer: Buffer.from(uploads[1], 'base64'),
		},
		...uploads.slice(2).map((encoded, index) => ({
			name: `Print ${index + 3}.png`,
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
	const place = async (name, x, y, openLibrary) => {
		if (openLibrary) await shelf();
		await page.getByRole('button', { name: `${name} Project artwork`, exact: true }).click();
		await page.mouse.click(x, y);
		await page.getByRole('button', { name: `Artwork ${name}.` }).waitFor();
	};
	await place('EXIF 6.jpg', 720, 505, false);
	await place('Cutout window.png', 950, 505, true);
	await place('Portrait quadrants.png', 490, 505, true);
	await page.getByRole('button', { name: 'Experience', exact: true }).click();
	const intro = page.getByRole('button', { name: 'Got it', exact: true });
	if (await intro.isVisible()) await intro.click();
	await page.getByRole('button', { name: 'Capture', exact: true }).click();
	await page.locator('[data-head-preview-button][aria-disabled="false"]').waitFor();
	await save();
	await page.getByRole('button', { name: 'World', exact: true }).click();
	return page.url();
}
