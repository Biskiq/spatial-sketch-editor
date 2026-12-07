(() => {
  const state = { mode: 'world', panel: 'properties', tool: 'Select' };
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const stage = $('#stage');
  const content = $('#view-content');
  const bottom = $('#stage-bottom');
  const inspector = $('#inspector');
  const iconNames = {pointer:'select',move:'move',turn:'rotate',wall:'wall',floor:'floor',door:'opening',chair:'furniture',light:'light',brush:'material',cube:'object',eye:'visibility',grid:'grid',sun:'light',camera:'camera',profile:'profile',section:'extrude',leaf:'nature'};
  const icon = (name) => `<svg aria-hidden="true"><use href="${`icons/icons.svg#${iconNames[name]}`}"></use></svg>`;
  const identity = (iconName, title, subtitle) => `<div class="identity"><span class="identity-icon">${icon(iconName)}</span><div><strong>${title}</strong><small>${subtitle}</small></div><span class="dots">•••</span></div>`;
  const row = (label, value) => `<div class="field"><span class="field-label">${label}</span><span class="value">${value}</span></div>`;
  const group = (title, body) => `<section class="property-section"><h3>${title}<span>⌃</span></h3>${body}</section>`;
  const treeRow = (label, kind = '◇', indent = '', selected = false, eye = true) => `<div class="tree-row ${indent} ${selected ? 'selected' : ''}"><span class="chev">${kind === '▾' ? '⌄' : ''}</span><span class="kind">${kind === '▾' ? '▱' : kind}</span><span>${label}</span>${eye ? '<span class="eye">◉</span>' : ''}</div>`;
  const tree = (title, rows, count = '') => `<div class="tree-space"><div class="panel-header"><h2>${title}</h2><span class="count">${count}</span><button data-command="Panel options" aria-label="Panel options">···</button></div><div class="tree">${rows}</div></div><div class="panel-resize" aria-hidden="true"></div>`;
  const tabs = (selected = 'properties') => `<div class="panel-tabs"><button data-panel="properties" class="${selected === 'properties' ? 'active' : ''}">Properties</button>${state.mode === 'world' || state.mode === 'studio' ? `<button data-panel="surface" class="${selected === 'surface' ? 'active' : ''}">Surface</button><button data-panel="optics" class="${selected === 'optics' ? 'active' : ''}">Light &amp; optics</button>` : ''}</div>`;
  const material = `<div class="swatch-row"><span class="swatch"></span><span><strong>Natural oak</strong><small>Warm · satin</small></span><button data-panel="surface" aria-label="Open Surface instrument">›</button></div>`;
  const worldTree = (technical) => tree('Hierarchy', treeRow('Architecture · grouping', '▾', '', false, false) + treeRow('North wall · Ground level', '◇', 'indent', technical) + treeRow('Openings', '◇', 'indent') + treeRow('Furnishings · grouping', '▾', '', false, false) + treeRow('Oak table', '◇', 'indent', !technical) + treeRow('Cane chair', '◇', 'indent') + treeRow('Lighting · grouping', '▾', '', false, false) + treeRow('Pendant', '☼', 'indent'));
  const studioTree = tree('Assembly', treeRow('Oak trestle table', '▾', '', true, false) + treeRow('Tabletop', '◇', 'indent') + treeRow('Leg profile', '⌁', 'indent') + treeRow('Cross rail', '◇', 'indent') + treeRow('Connections · references', '⌘', 'indent'));
  const experienceTree = tree('Experience', treeRow('Views · Camera', '▾', '', false, false) + treeRow('01 · Entrance', '◫', 'indent') + treeRow('02 · Afternoon', '◫', 'indent', true) + treeRow('Presentations · Experience', '▾', '', false, false) + treeRow('A quiet workspace', '▤', 'indent') + treeRow('Guides · Experience', '▾', '', false, false) + treeRow('Studio visit', '▷', 'indent'));
  function properties() {
    if (state.mode === 'studio') return identity('cube', 'Oak trestle table', 'Assembly · local construction') + group('Dimensions', row('Width', '1.600 m') + row('Depth', '0.800 m') + row('Height', '0.750 m')) + group('Construction', `<div class="field"><span class="field-label">Plane</span><span class="value wide">Top / local &nbsp;⌄</span></div>${row('Constraint', 'Along edge')}<button class="panel-action" data-command="Edit profile">Edit profile points &nbsp; ↗</button>`) + group('Relationships', '<div class="field"><span class="field-label">Context</span><span>Table assembly &nbsp;›</span></div>');
    if (state.mode === 'experience') return identity('camera', 'Afternoon in the atelier', 'View 02 · Camera') + group('Framing', row('Projection', 'Perspective') + row('Lens', '35 mm') + row('Frame', '16 : 9')) + group('Referenced by', '<div class="field"><span class="field-label">Presentation</span><span>A quiet workspace &nbsp;↗</span></div><div class="field"><span class="field-label">Guide Stop</span><span>02 · The atelier &nbsp;↗</span></div><small>Reference context · not View properties</small>');
    if (state.mode === 'technical') return identity('wall', 'North wall', 'Architecture · Ground level') + group('Dimensions', row('Length', '7.200 m') + row('Height', '3.100 m') + row('Thickness', '0.180 m')) + group('Placement', '<div class="field"><span class="field-label">Base</span><span>Ground level</span></div><div class="field"><span class="field-label">Direction</span><span>Inward &nbsp; →</span></div><button class="panel-action" data-command="Edit wall shape">Edit wall shape &nbsp; ↗</button>') + group('Finish', '<div class="field"><span class="field-label">Material</span><span>Warm plaster</span></div>');
    return identity('cube', 'Oak table', 'Furnishing · Ground level') + group('Size', row('Width', '1.600 m') + row('Depth', '0.800 m') + row('Height', '0.750 m')) + group('Placement', '<div class="field"><span class="field-label">On</span><span class="value wide">Ground level &nbsp;⌄</span></div>' + row('Base elevation', '0.000 m') + row('Rotation', '28.0°') + '<button class="panel-action" data-command="Precise placement">Precise placement… &nbsp; ↗</button>') + group('Finish', material);
  }
  function surface() {
    return identity('brush', 'Natural oak', 'Surface · shared authoring context') + '<div class="instrument-topline"><span>FINISH / MATERIAL</span><span>Illustrative future depth</span></div><div class="material-preview"></div><div class="chips"><span class="chip active">Appearance</span><span class="chip">Mapping</span><span class="chip">Layers</span></div>' + group('Character', row('Warmth', '0.38') + row('Roughness', '0.52') + '<div class="field"><span class="field-label">Grain direction</span><span>Along length &nbsp; ↗</span></div>') + group('Coating', '<div class="field"><span class="field-label">Finish</span><span>Satin oil</span></div><div class="meter"></div><div class="field"><span class="field-label">Coat strength</span><span>35%</span></div>') + '<a class="panel-action" href="instruments.html#surface">View advanced Surface study &nbsp; ↗</a>';
  }
  function optics() {
    return identity('sun', 'Afternoon light', 'Environment · illustrative instrument') + '<div class="instrument-topline"><span>LIGHT &amp; ATMOSPHERE</span><span>Extended concept</span></div><div class="material-preview optic"></div><div class="chips"><span class="chip active">Light</span><span class="chip">Sky</span><span class="chip">Optics</span></div>' + group('Daylight', '<div class="field"><span class="field-label">Brightness</span><span>68%</span></div><div class="meter"></div><div class="field"><span class="field-label">Warmth</span><span>Late afternoon</span></div>' + row('Time', '16:45')) + group('Optical reading', row('Exposure', '+0.3 EV') + row('Highlight rolloff', 'Soft') + '<div class="field"><span class="field-label">Show light paths</span><span>Off</span></div>') + '<a class="panel-action" href="instruments.html#optics">View celestial instrument study &nbsp; ↗</a>';
  }
  function renderInspector() {
    const head = state.mode === 'studio' ? studioTree : state.mode === 'experience' ? experienceTree : worldTree(state.mode === 'technical');
    inspector.innerHTML = head + `<div class="properties-space">${tabs(state.panel)}<div class="property-body">${state.panel === 'surface' ? surface() : state.panel === 'optics' ? optics() : properties()}</div></div>`;
  }
  const tools = [ ['wall', 'Wall'], ['floor', 'Floor'], ['door', 'Opening'], ['chair', 'Furnish'], ['brush', 'Paint'], ['light', 'Light'], ['leaf', 'Nature'] ];
  function palette() {
    return `<div class="palette"><div class="palette-heading"><strong>Create</strong><span>WORLD</span></div>${tools.map(([glyph, name]) => `<button class="palette-button" data-tool="${name}"><span class="palette-icon">${icon(glyph)}</span>${name}</button>`).join('')}<button class="palette-button palette-more" data-command="More creation tools" aria-label="More creation tools">···</button></div>`;
  }
  function studioPalette() {
    const studioTools = [['profile','Profile'],['section','Form'],['cube','Component'],['move','Arrange'],['brush','Surface']];
    return `<div class="palette"><div class="palette-heading"><strong>Construct</strong><span>STUDIO</span></div>${studioTools.map(([glyph, name]) => `<button class="palette-button" ${name === 'Surface' ? 'data-panel="surface"' : `data-tool="${name}"`}><span class="palette-icon">${icon(glyph)}</span>${name}</button>`).join('')}</div>`;
  }
  const sequence = `<div class="sequence"><div class="sequence-head"><strong>Studio visit</strong><span>GUIDE / SEQUENCE</span><button data-command="Play sequence" aria-label="Play sequence">▶</button><span>00:08.0 / 00:26.0</span></div><div class="sequence-track"><div class="stop"><strong>01 &nbsp; Arrival</strong>Entrance view · 6 s</div><div class="travel"></div><div class="stop"><strong>02 &nbsp; The atelier</strong>Afternoon view · 8 s</div><div class="playhead"></div><div class="travel"></div><div class="stop"><strong>03 &nbsp; Materials</strong>Detail view · 5 s</div></div></div>`;
  function renderMenus() {
    const add = state.mode === 'studio' ? [['Draw form','Form'],['Add part','Part'],['Insert object copy','Object copy']] : state.mode === 'experience' ? [['Create View','View'],['Create Presentation','Presentation'],['Create Guide','Guide'],['Add Stop','Stop']] : [['Wall','Wall'],['Opening','Opening'],['Object','Object…'],['Light','Light…']];
    $('[data-menu-panel="add"]').innerHTML = `<p>${state.mode === 'technical' ? 'World' : state.mode} · illustrative</p>` + add.map(([command, label]) => `<button data-command="${command}">${label}</button>`).join('');
    const worldReading = state.mode === 'world' || state.mode === 'technical';
    $('[data-menu-panel="view"]').innerHTML = (worldReading ? '<button data-mode="world">Perspective</button><button data-mode="technical">Plan</button>' : state.mode === 'studio' ? '<button data-command="Studio perspective">Perspective</button><button data-command="Local construction reading">Local construction reading…</button>' : '<button data-command="Through View">Through View</button><button data-command="Outside View">Outside View</button>') + '<button data-command="Frame selection">Frame selection</button><hr><button data-command="Snapping">Snapping…</button><button data-command="Units">Units…</button>';
    const instruments = state.mode === 'world' || state.mode === 'studio' ? '<button data-panel="surface">Surface…</button><button data-panel="optics">Light &amp; optics…</button>' : '';
    $('[data-menu-panel="window"]').innerHTML = `<p>Instruments · illustrative</p><button data-panel="properties">Hierarchy &amp; Properties <span>✓</span></button><button data-command="Hierarchy">Hierarchy</button><button data-command="Library">Library</button><button data-command="Environment">Environment</button>${instruments}${state.mode === 'studio' ? '<button data-command="Construction">Construction</button>' : ''}${state.mode === 'experience' ? '<button data-command="Sequence">Sequence</button>' : ''}<hr><button data-command="Arrange panels">Arrange panels…</button><button data-restore>Restore default workspace</button>`;
  }
  function render() {
    const mode = state.mode;
    state.tool = 'Select';
    $$('.rail-button[data-tool]').forEach(button => button.classList.toggle('active', button.dataset.tool === state.tool));
    renderMenus();
    stage.className = `stage ${mode}`;
    content.replaceChildren($(`#${mode === 'technical' ? 'technical' : mode}-stage`).content.cloneNode(true));
    bottom.innerHTML = mode === 'experience' ? sequence : mode === 'studio' ? studioPalette() : mode === 'technical' ? '' : palette();
    const title = {world:["WORLD / GROUND LEVEL", "Artist's Study"], technical:["WORLD / TECHNICAL READING", "Artist's Study"], studio:["STUDIO / OBJECT", "Oak trestle table"], experience:["EXPERIENCE / PRESENTATION", "Atelier visit"]}[mode];
    $('#stage-context').textContent = title[0]; $('#stage-title').textContent = title[1];
    $('#status-workspace').textContent = mode === 'technical' ? 'World' : mode[0].toUpperCase() + mode.slice(1);
    $('#status-hint').textContent = {world:'Select an object · choose Move to reposition', technical:'Wall selected · edit endpoints or enter a length', studio:'Assembly selected · local plane and constraints', experience:'View 02 · adjust framing'}[mode];
    $('#status-measure').textContent = {world:'Ground level', technical:'7.200 m · wall', studio:'Local / top plane', experience:'00:08.0'}[mode];
    $$('.workspace').forEach(button => {const active = button.dataset.mode === (mode === 'technical' ? 'world' : mode); button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active));});
    $$('.reading').forEach(button => {const active = button.dataset.mode === mode; button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active));});
    $('.view-switch').hidden = mode === 'studio' || mode === 'experience';
    renderInspector();
  }
  function closeMenus() { $$('.menu').forEach(panel => panel.hidden = true); $$('.menu-trigger').forEach(button => button.setAttribute('aria-expanded','false')); }
  let noticeTimer;
  function notice(text) { const el = $('#notice'); el.textContent = text + ' · conceptual demonstration only'; el.classList.add('visible'); clearTimeout(noticeTimer); noticeTimer = setTimeout(() => el.classList.remove('visible'), 3000); }
  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-menu]');
    if (trigger) { const panel = $(`[data-menu-panel="${trigger.dataset.menu}"]`); const open = panel.hidden; closeMenus(); panel.hidden = !open; trigger.setAttribute('aria-expanded', String(open)); return; }
    const mode = event.target.closest('[data-mode]');
    if (mode) { state.mode = mode.dataset.mode; state.panel = 'properties'; closeMenus(); render(); return; }
    const panel = event.target.closest('[data-panel]');
    if (panel) { state.panel = panel.dataset.panel; closeMenus(); renderInspector(); return; }
    const restore = event.target.closest('[data-restore]');
    if (restore) { state.panel = 'properties'; closeMenus(); render(); notice('Default composition restored'); return; }
    const tool = event.target.closest('[data-tool]');
    if (tool) { state.tool = tool.dataset.tool; $$('.rail-button[data-tool]').forEach(button => button.classList.toggle('active',button.dataset.tool === state.tool)); $$('.palette-button[data-tool]').forEach(button => button.classList.toggle('active',button.dataset.tool === state.tool)); $('#status-hint').textContent = state.tool + ' · illustrative tool'; notice(state.tool); return; }
    const command = event.target.closest('[data-command]');
    if (command) { closeMenus(); notice(command.dataset.command); return; }
    if (!event.target.closest('.menu')) closeMenus();
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenus(); });
  render();
})();
