<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { projectApiOrigin } from '$lib/platform/api-origin';
	import { authDiagnosticText, createProjectAuth, projectAuthReturnTo, ProjectAuthError } from '$lib/platform/project-identity';

	type Mode = 'login' | 'register' | 'enroll';

	const apiOrigin = projectApiOrigin();
	const auth = apiOrigin ? createProjectAuth(apiOrigin) : null;
	const intent = $derived(page.url.searchParams.get('intent') === 'save' ? 'save' : 'projects');
	const returnTo = $derived(projectAuthReturnTo(page.url.searchParams.get('returnTo')));
	const cancelTo = $derived(intent === 'save'
		? `/?auth=cancelled&intent=save${returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ''}`
		: returnTo ?? '/');
	const usernamePattern = /^[A-Za-z0-9_.-]{3,32}$/;
	let mode = $state<Mode>('login');
	let username = $state('');
	let password = $state('');
	let busy = $state(false);
	let checking = $state(auth !== null);
	let notice = $state('');
	let diagnostic = $state('');

	async function continueAfterSignIn(): Promise<void> {
		let destination = returnTo ?? '/projects';
		if (intent === 'save') {
			const { readPendingCapture } = await import('$lib/authoring/save/pending-capture');
			const pending = readPendingCapture();
			if (pending.status === 'ready') {
				const url = new URL(
					projectAuthReturnTo(returnTo, pending.project.id) ?? `/project/${encodeURIComponent(pending.project.id)}/spatial`,
					page.url.origin,
				);
				url.searchParams.set('resume-save', '1');
				destination = url.pathname + url.search;
			} else {
				// Keep the existing recovery screen for incompatible or expired captures.
				destination = '/?auth=success&intent=save';
			}
		}
		await goto(destination, { replaceState: true });
	}

	function showFailure(error: unknown): void {
		notice = error instanceof ProjectAuthError ? error.message : 'Sign-in could not continue. Try again.';
		diagnostic = authDiagnosticText(error) || 'sign-in · continuation_failed';
	}

	onMount(() => {
		if (!auth) return;
		const controller = new AbortController();
		void (async () => {
			try {
				const session = await auth.getSession(controller.signal);
				if (controller.signal.aborted || !session.authenticated) return;
				if (!await auth.getCredentialStatus(controller.signal)) {
					mode = 'enroll';
				} else if (!controller.signal.aborted) {
					await continueAfterSignIn();
				}
			} catch (error) {
				if (!controller.signal.aborted) showFailure(error);
			} finally {
				if (!controller.signal.aborted) checking = false;
			}
		})();
		return () => controller.abort();
	});

	function setMode(next: 'login' | 'register'): void {
		mode = next;
		notice = '';
		diagnostic = '';
		password = '';
	}

	async function submit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (!auth || busy || checking) return;
		diagnostic = '';
		if (!usernamePattern.test(username)) {
			notice = 'Username must be 3–32 characters using letters, numbers, dot, underscore or hyphen.';
			return;
		}
		if (password.length < 8 || password.length > 128) {
			notice = 'Password must be between 8 and 128 characters.';
			return;
		}

		busy = true;
		notice = '';
		try {
			await auth.submitCredentials(mode === 'enroll' ? 'credentials' : mode, username, password);
			password = '';
			await continueAfterSignIn();
		} catch (error) {
			showFailure(error);
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head>
	<title>Sign in · Biskiq Editor</title>
</svelte:head>

<main class="login-page">
	<section class="login-card" aria-labelledby="login-title">
		<p class="eyebrow">Biskiq Editor</p>
		<h1 id="login-title">{mode === 'enroll' ? 'Set up your password' : mode === 'register' ? 'Create an account' : 'Sign in'}</h1>
		<p class="lede">
			{mode === 'enroll'
				? 'Choose a username and password for this existing account. Your projects stay with it.'
				: mode === 'register'
					? 'Create an account to save and open your cloud projects.'
					: 'Sign in to save and open your cloud projects.'}
		</p>
		{#if checking}
			<p role="status">Checking session…</p>
		{:else if !auth}
			<p class="status" role="alert">Sign-in needs the Cloud API. You can still edit locally.</p>
		{:else}
			<form onsubmit={submit}>
				<label for="username">Username</label>
				<input id="username" name="username" bind:value={username} autocomplete="username" minlength="3" maxlength="32" required />
				<label for="password">{mode === 'login' ? 'Password' : 'New password'}</label>
				<input
					id="password"
					name="password"
					type="password"
					bind:value={password}
					autocomplete={mode === 'login' ? 'current-password' : 'new-password'}
					minlength="8"
					maxlength="128"
					required
				/>
				<p class="hint">Use 8–128 characters for the password.</p>
				<button class="primary" type="submit" disabled={busy}>
					{busy ? 'Please wait…' : mode === 'enroll' ? 'Save password' : mode === 'register' ? 'Create account' : 'Sign in'}
				</button>
			</form>
			{#if mode !== 'enroll'}
				<p class="switch">
					{mode === 'login' ? 'New here?' : 'Already have an account?'}
					<button type="button" class="text-button" disabled={busy} onclick={() => setMode(mode === 'login' ? 'register' : 'login')}>
						{mode === 'login' ? 'Create an account' : 'Sign in'}
					</button>
				</p>
			{/if}
		{/if}
		{#if notice}<p class="status" role="alert">{notice}</p>{/if}
		{#if diagnostic}
			<p><code>{diagnostic}</code></p>
			<button type="button" onclick={() => void navigator.clipboard?.writeText(diagnostic)}>Copy details</button>
		{/if}
		<a class="back-link" href={cancelTo}>Back to editing</a>
	</section>
</main>

<style>
	:global(body) { margin: 0; background: #111117; color: #f4f0e9; font-family: Inter, ui-sans-serif, system-ui, sans-serif; }
	.login-page { display: grid; min-height: 100dvh; place-items: center; padding: 1.5rem; box-sizing: border-box; background: radial-gradient(circle at 50% 0%, #302b38, #111117 58%); }
	.login-card { width: min(30rem, 100%); padding: 2rem; border: 1px solid #4d4655; border-radius: 0.8rem; background: rgb(25 24 31 / 92%); box-shadow: 0 1.5rem 4rem rgb(0 0 0 / 28%); box-sizing: border-box; }
	.eyebrow { margin: 0 0 0.8rem; color: #c9a9ff; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; }
	h1 { margin: 0; font-size: clamp(1.8rem, 5vw, 2.8rem); line-height: 1.05; }
	.lede { margin: 1rem 0 1.5rem; color: #bcb5c4; line-height: 1.5; }
	form { display: grid; gap: 0.55rem; }
	label { margin-top: 0.6rem; font-size: 0.88rem; font-weight: 650; }
	input { width: 100%; padding: 0.7rem 0.75rem; border: 1px solid #635a6f; border-radius: 0.4rem; background: #111117; color: inherit; font: inherit; box-sizing: border-box; }
	input:focus-visible, button:focus-visible, a:focus-visible { outline: 2px solid #c9a9ff; outline-offset: 2px; }
	.hint { margin: 0.1rem 0 0.5rem; color: #bcb5c4; font-size: 0.8rem; }
	button { display: inline-block; width: fit-content; padding: 0.65rem 0.85rem; border: 1px solid #635a6f; border-radius: 0.4rem; background: #292632; color: inherit; font: inherit; cursor: pointer; text-decoration: none; }
	button:hover:not(:disabled) { border-color: #c9a9ff; }
	button:disabled { cursor: default; opacity: 0.55; }
	.primary { border-color: #b997f2; background: #8f69c8; color: var(--shell-white); }
	.status { color: #e3c4c4; line-height: 1.4; }
	.switch { display: flex; align-items: center; gap: 0.4rem; color: #bcb5c4; font-size: 0.9rem; }
	.text-button { padding: 0; border: 0; background: transparent; color: #d4baff; text-decoration: underline; }
	.back-link { display: inline-block; margin-top: 1.3rem; color: #d4baff; }
</style>
