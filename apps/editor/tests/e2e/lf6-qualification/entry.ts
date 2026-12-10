import { mount } from 'svelte';
import QualificationRoot from './QualificationRoot.svelte';
import ColdPreview from '../lf5-qualification/ColdPreview.svelte';

const target = document.getElementById('harness');
if (target === null) throw new Error('the harness root is missing');
mount(new URL(location.href).searchParams.has('preview') ? ColdPreview : QualificationRoot, { target });
