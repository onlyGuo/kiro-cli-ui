import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        external: ['node-pty'],
        // computer-mcp and employee-mcp run as their own processes.
        input: { index: 'src/main/index.ts', 'computer-mcp': 'src/main/computer-mcp.ts', 'employee-mcp': 'src/main/employee-mcp.ts' }
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        // Sandboxed preload scripts must be CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    plugins: [react()]
  }
})
