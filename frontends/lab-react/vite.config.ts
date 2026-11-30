import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { labConfig } from '../vite.shared';

export default defineConfig(labConfig('react', [react()]));
