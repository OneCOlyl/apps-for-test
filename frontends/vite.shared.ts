// Общий конфиг Vite для лабораторий. В dev API/WS проксируются на frontend-контейнер (make up),
// поэтому запросы идут same-origin, как в проде, и CORS не нужен.
import type { PluginOption, UserConfig } from 'vite';

const DEV_PORTS: Record<string, number> = { vanilla: 5101, angular: 5102, react: 5103, vue: 5104, svelte: 5105, solid: 5106, console: 5107 };
const BACKEND = process.env.LAB_BACKEND ?? 'http://localhost:18090';

export function labConfig(name: string, plugins: PluginOption[] = []): UserConfig {
  return {
    base: `/${name}/`,
    plugins,
    server: {
      port: DEV_PORTS[name],
      proxy: {
        '/api': BACKEND,
        '/runner': BACKEND,
        '/feed': { target: BACKEND, ws: true },
      },
    },
    build: { target: 'es2022', sourcemap: true },
  };
}
