import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  splitting: false,
  // 共享包为 TS 源码，打包进产物；其余三方依赖保持外部引用
  noExternal: ['@agentweave/shared'],
});
