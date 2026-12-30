import tailwindcss from '@tailwindcss/vite'
import traitcss from 'traitcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  base: '/traitcss/',
  plugins: [traitcss(), tailwindcss()],
  server: { port: 5183, strictPort: true },
  preview: { port: 5183, strictPort: true },
})
