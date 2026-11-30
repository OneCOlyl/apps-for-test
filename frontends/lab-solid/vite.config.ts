import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import { labConfig } from '../vite.shared';

export default defineConfig(labConfig('solid', [solid()]));
