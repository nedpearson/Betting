import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { astraReview } from './api/_astra.mjs'
import { review } from './api/_evidence_review.ts'

// Vite normally proxies /api to Python. Use the same server-only review handlers
// as Vercel for local development, without defining secrets in the client bundle.
function localReviews(): Plugin {
  return {
    name: 'local-research-review',
    apply: 'serve',
    configureServer(server) {
      const env = loadEnv(server.config.mode, server.config.envDir, ['OPENAI_API_KEY','BOI_AI_REVIEW_ENABLED'])
      server.middlewares.use(async (req,res,next) => {
        const url = new URL(req.url || '/', 'http://localhost')
        const view = url.searchParams.get('view')
        if (url.pathname !== '/api/markets' || (view !== 'astra' && view !== 'evidence_review')) return next()
        const reply = {
          setHeader: res.setHeader.bind(res),
          status(code: number) { res.statusCode = code; return this },
          json(body: unknown) { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(body)) },
        }
        try {
          const chunks: Buffer[] = []
          let bytes = 0
          for await (const chunk of req) {
            bytes += chunk.length
            if (bytes > 160000) return reply.status(413).json({error:'Review too large'})
            chunks.push(chunk)
          }
          const body = bytes ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null
          const handler = view === 'astra' ? astraReview : review
          await handler({method:req.method, headers:req.headers, body}, reply, env, true)
        } catch {
          reply.status(400).json({error:'Review request failed'})
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), localReviews()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
})
