import { mount } from 'svelte';
import OrbitRoot from './OrbitRoot.svelte';

const target = document.getElementById('harness');
if (target === null) throw new Error('the harness root is missing');
mount(OrbitRoot, { target });
