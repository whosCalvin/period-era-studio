import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// viteSingleFile 把 JS/CSS/字体全部内联进 dist/index.html，
// 这样 build 产物可以直接双击（file://）打开，无需本地服务器。
export default defineConfig({
  base: './',
  plugins: [react(), viteSingleFile()],
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
});
