import tailwindcss from '@tailwindcss/vite'
import traitcss from 'traitcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [traitcss(), tailwindcss()],
  server: { port: 5179, strictPort: true },
})
