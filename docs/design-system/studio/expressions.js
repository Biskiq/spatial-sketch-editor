// Shared expression disclosure for Properties and Repeat.
import * as D from './model.js';
import * as A from './actions.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const parameterValue = (p) => p.kind === 'count' ? String(p.value) : D.fmtLen(p.value);

export function expressionButton(label, binding) {
	return `<button type="button" class="expression-toggle" title="${esc(label)} expression" aria-label="${esc(label)} expression" aria-expanded="false" data-driven="${!!binding}">ƒx</button>`;
}

let activeEditor = null;

export function wireExpression(input, o, target, label, restore) {
	const button = input.nextElementSibling;
	const binding = D.bindingFor(o, target.scope, target.id, target.port);
	const count = target.port === 'count';
	const accepted = input.value;
	input.addEventListener('input', () => {
		if (!input.value.trimStart().startsWith('=')) return;
		const text = input.value;
		input.value = accepted;
		open(text);
	});
	const acceptNumber = () => {
		if (input.value === accepted) return;
		const value = count ? Number(input.value.trim()) : D.parseLen(input.value, 'mm');
		if (!Number.isFinite(value) || (count && !Number.isInteger(value))) {
			restore();
			return;
		}
		A.setPort(target, value);
	};
	input.addEventListener('change', acceptNumber);
	input.addEventListener('keydown', (event) => {
		if (event.key !== 'Enter' || input.value === accepted) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		acceptNumber();
	});
	button.onclick = () => {
		if (button.getAttribute('aria-expanded') === 'true') activeEditor?.();
		else open(binding ? D.exprWords(o, binding.expr, true) : '= ');
	};

	function open(text) {
		activeEditor?.(false);
		const editor = document.createElement('form');
		editor.className = 'expression-editor';
		editor.setAttribute('aria-label', `${label} expression editor`);
		editor.innerHTML = `
			<label>${esc(label)} expression<input class="expression-text" value="${esc(text)}" autocomplete="off" spellcheck="false"></label>
			<div role="group" aria-label="Compatible parameters" class="expression-options"></div>
			<p class="expression-error" role="status" hidden></p>
			<div class="expression-actions">
				<button type="submit">Apply</button>
				<button type="button" data-create>New parameter</button>
				${binding ? '<button type="button" data-unbind title="Keep the evaluated value">Unbind</button>' : ''}
				<button type="button" data-close>Cancel</button>
			</div>
			<div class="expression-create" hidden>
				<label>Parameter name<input data-name autocomplete="off" placeholder="e.g. shelf_width"></label>
				<button type="button" data-save>Create and bind</button>
			</div>`;
		button.setAttribute('aria-expanded', 'true');
		button.closest('.field, .repeat-field').append(editor);
		const expr = editor.querySelector('.expression-text');
		const options = editor.querySelector('.expression-options');
		const create = editor.querySelector('.expression-create');
		const name = editor.querySelector('[data-name]');
		const error = editor.querySelector('.expression-error');
		let selected = -1;
		let matches = [];
		let token = null;

		function close(focus = true) {
			editor.remove();
			button.setAttribute('aria-expanded', 'false');
			document.removeEventListener('pointerdown', outside, true);
			if (activeEditor === close) activeEditor = null;
			if (focus) button.focus();
		}
		function outside(event) {
			if (!editor.contains(event.target) && event.target !== button) close(false);
		}
		function update() {
			const end = expr.selectionStart;
			const start = Math.max(expr.value.lastIndexOf('=', end - 1), ...['+', '-', '−', '*', '×', '/'].map((ch) => expr.value.lastIndexOf(ch, end - 1))) + 1;
			const before = expr.value.slice(start, end);
			const after = expr.value.slice(end).match(/^[a-z0-9_]*(?: +[a-z0-9_]+)*/i)?.[0] || '';
			const partial = before.trimStart();
			token = /^[a-z][a-z0-9_ ]*$/i.test(partial) || !partial ? { start: end - partial.length, end: end + after.length } : null;
			matches = token ? o.params.filter((p) => (p.kind === 'count') === count && p.name.toLowerCase().startsWith(partial.trimEnd().toLowerCase())) : [];
			selected = -1;
			options.innerHTML = matches.map((p, index) => `<button type="button" data-option="${index}"><span>${esc(p.name)}</span><small>${esc(parameterValue(p))}</small></button>`).join('');
			if (!matches.length && token) options.textContent = 'No matching parameters';
		}
		function insert(index) {
			const p = matches[index];
			if (!p || !token) return;
			expr.setRangeText(p.name, token.start, token.end, 'end');
			expr.focus();
			update();
		}
		function showError(message) {
			error.textContent = message;
			error.hidden = false;
		}
		function createAndBind() {
			const value = target.scope === 'repeat'
				? D.effectiveRepeat(o, D.repeatOf(o, target.id))[target.port]
				: D.portValue(o, D.effectivePart(o, D.partOf(o, target.id)), target.port);
			const result = D.nameValue(o, target, name.value.trim(), value);
			if (!result.ok) return showError(result.message || 'This value cannot be bound.');
			close();
			A.acceptExpression(result);
		}

		activeEditor = close;
		document.addEventListener('pointerdown', outside, true);
		expr.addEventListener('input', () => { error.hidden = true; update(); });
		expr.addEventListener('click', update);
		options.onclick = (event) => {
			const option = event.target.closest('[data-option]');
			if (option) insert(Number(option.dataset.option));
		};
		editor.onkeydown = (event) => {
			event.stopPropagation();
			if (event.key === 'Escape') {
				event.preventDefault();
				close();
			} else if (event.target === name && event.key === 'Enter') {
				event.preventDefault();
				createAndBind();
			} else if (event.target === expr && ['ArrowDown', 'ArrowUp'].includes(event.key) && matches.length) {
				event.preventDefault();
				const delta = event.key === 'ArrowDown' ? 1 : -1;
				selected = selected < 0 ? (delta > 0 ? 0 : matches.length - 1) : (selected + delta + matches.length) % matches.length;
				for (const option of options.children) option.setAttribute('aria-current', Number(option.dataset.option) === selected);
				options.children[selected].scrollIntoView({ block: 'nearest' });
			} else if (event.target === expr && event.key === 'Enter' && selected >= 0) {
				event.preventDefault();
				insert(selected);
			}
		};
		expr.addEventListener('keyup', (event) => {
			if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) update();
		});
		editor.onsubmit = (event) => {
			event.preventDefault();
			const parsed = D.parseExpr(o, expr.value, count);
			if (parsed.error) return showError(parsed.message);
			const result = D.bind(o, target, parsed.expr);
			if (!result.ok && !result.held) return showError(result.message);
			close();
			A.acceptExpression(result);
		};
		editor.querySelector('[data-create]').onclick = () => { create.hidden = false; name.focus(); };
		editor.querySelector('[data-save]').onclick = createAndBind;
		editor.querySelector('[data-close]').onclick = () => close();
		const unbind = editor.querySelector('[data-unbind]');
		if (unbind) unbind.onclick = () => { close(); A.unbind(binding.id); };
		expr.focus();
		expr.setSelectionRange(expr.value.length, expr.value.length);
		update();
		editor.scrollIntoView({ block: 'nearest' });
	}
}

export function closeExpression() {
	activeEditor?.(false);
}

export function driverChooser(driver) {
	return `<div class="driver-box">
		<b>Choose a driving parameter</b>
		<span>${esc(D.portWords(driver.target.port))} → ${esc(D.fmtLen(driver.value))}</span>
		<div class="chips">
			${driver.drivers.map((p) => `<button type="button" data-pick-driver="${esc(p.id)}">${esc(p.name)} · ${esc(parameterValue(p))}</button>`).join('')}
			<button type="button" data-cancel-driver>Cancel</button>
		</div>
	</div>`;
}

export function wireDriverChooser(el) {
	el.querySelectorAll('[data-pick-driver]').forEach((button) => (button.onclick = () => A.chooseDriver(button.dataset.pickDriver)));
	const cancel = el.querySelector('[data-cancel-driver]');
	if (cancel) cancel.onclick = () => A.chooseDriver(null);
}
