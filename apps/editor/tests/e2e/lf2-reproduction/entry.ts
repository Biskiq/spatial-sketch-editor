import { mount } from 'svelte';
import Harness from './Harness.svelte';

const target = document.getElementById('harness');
if (target === null) throw new Error('the harness root is missing');
mount(Harness, { target });
