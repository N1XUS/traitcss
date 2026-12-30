import tailwindcss from '@tailwindcss/vite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import traitcss from 'traitcss/vite'
import { defineConfig } from 'vite'

// The page sends its numbers here, so a phone's results can be read on the computer.
const results = process.env.STRESS_RESULTS ?? path.join(os.tmpdir(), 'traitcss-stress.jsonl')

export default defineConfig({
  plugins: [
    traitcss(),
    tailwindcss(),
    {
      name: 'stress-results',
      configureServer(server) {
        server.middlewares.use('/results', (request, response) => {
          let body = ''
          request.on('data', (chunk) => (body += chunk))
          request.on('end', () => {
            fs.appendFileSync(results, JSON.stringify(JSON.parse(body)) + '\n')
            response.end()
          })
        })
      },
    },
  ],
  server: { port: 5181, strictPort: true },
})
