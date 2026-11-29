import { mount } from 'svelte';
import TileHarness from './TileHarness.svelte';

const target = document.getElementById('harness');
if (target === null) throw new Error('the harness root is missing');
mount(TileHarness, { target });
