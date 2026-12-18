import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Run the same per-request access checks as production. A blanket proxy to a
// single-owner Python process would let local clients skip the account boundary.
function localApi(): Plugin {
  const routes = new Set(['members','markets','agents','best_trade','opportunities','calibration',
    'health','kill_switch','orders','portfolio','settings/kalshi'])
  return {
    name: 'local-authenticated-api',
    apply: 'serve',
    configureServer(server) {
      const env = loadEnv(server.config.mode, server.config.envDir, ['BOI_', 'KALSHI_', 'OPENAI_API_KEY'])
      for (const [name, value] of Object.entries(env)) process.env[name] ??= value
      server.middlewares.use('/api', async (req,res) => {
        const url = new URL(req.url || '/', 'http://localhost')
        const path = url.pathname.slice(1)
        const reply = {
          setHeader: res.setHeader.bind(res),
          getHeader: res.getHeader.bind(res),
          status(code:number) { res.statusCode = code; return this },
          json(body:unknown) { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(body)) },
          end() { res.end() },
        }
        if (!routes.has(path)) return reply.status(404).json({error:'Unknown endpoint'})
        try {
          const chunks: Buffer[] = []
          let bytes = 0
          for await (const chunk of req) {
            bytes += chunk.length
            if (bytes > 160000) return reply.status(413).json({error:'Request too large'})
            chunks.push(chunk)
          }
          const body = bytes ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
          const route = await server.ssrLoadModule('/api/'+path+'.ts')
          await route.default({url:'/api'+req.url,method:req.method,headers:req.headers,socket:req.socket,
            query:Object.fromEntries(url.searchParams),body},reply)
        } catch {
          if (!res.headersSent) reply.status(400).json({error:'Request failed'})
          else res.end()
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), localApi()],
  server: {port:5173},
})
