import { mount } from 'svelte';
import StageRoot from './StageRoot.svelte';
import PreviewRoot from './PreviewRoot.svelte';

const target = document.getElementById('harness');
if (target === null) throw new Error('the harness root is missing');
mount(new URL(location.href).searchParams.has('preview') ? PreviewRoot : StageRoot, { target });
