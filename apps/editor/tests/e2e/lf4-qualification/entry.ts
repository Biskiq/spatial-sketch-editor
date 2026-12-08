import { mount } from 'svelte';
import QualificationRoot from './QualificationRoot.svelte';

const target = document.getElementById('harness');
if (target === null) throw new Error('the harness root is missing');
mount(QualificationRoot, { target });
