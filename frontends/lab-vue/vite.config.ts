import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { labConfig } from '../vite.shared';

export default defineConfig(labConfig('vue', [vue()]));
