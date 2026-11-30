import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { labConfig } from '../vite.shared';

export default defineConfig(labConfig('svelte', [svelte()]));
