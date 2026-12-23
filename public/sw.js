// Service worker do app do motorista.
// Páginas: tenta a rede e, sem sinal, mostra a última versão salva. Arquivos do app: guardados para abrir rápido.
const VERSAO = 'fg-v2'
const PAGINAS = 'fg-paginas-' + VERSAO
const ESTATICOS = 'fg-estaticos-' + VERSAO

// Guarda os arquivos que a página usa: sem isso, uma tela nunca aberta com internet apareceria sem sinal, mas os botões não funcionariam.
async function guardarArquivos(html) {
  const c = await caches.open(ESTATICOS)
  const urls = new Set((html.match(/static\/(?:chunks|css|media)\/[\w\-.~/%]+\.(?:js|css|woff2)/g) || []).map((u) => '/_next/' + u))
  await Promise.all([...urls].map(async (u) => { if (!(await c.match(u))) { const r = await fetch(u); if (r.ok) await c.put(u, r) } }))
}

// Página que redireciona (ex.: "Lançar gasto" sem viagem aberta) não é guardada: o navegador recusaria mostrá-la sem sinal.
async function renovar(limpar) {
  if (limpar) await caches.delete(PAGINAS)
  const c = await caches.open(PAGINAS)
  for (const p of ['/m', '/m/gasto']) {
    const res = await fetch(p, { cache: 'no-store' })
    if (res.ok && !res.redirected) { await guardarArquivos(await res.clone().text()); await c.put(p, res); continue }
    if (res.redirected) await c.delete(p)
    if (p === '/m' || !res.redirected) throw new Error('página não guardada: ' + p) // sem sessão ou falha: o app pede de novo depois
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil(renovar(false).catch(() => {}))
  self.skipWaiting()
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((ks) => Promise.all(ks.filter((k) => !k.endsWith(VERSAO)).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  )
})

// O app avisa quando muda o motorista ou a viagem; a resposta confirma que as páginas novas foram guardadas.
self.addEventListener('message', (e) => {
  if (e.data?.tipo === 'renovar') e.waitUntil(renovar(e.data.limpar).then(() => e.ports[0]?.postMessage('ok')).catch(() => {}))
})

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== location.origin) return

  if (url.pathname.startsWith('/_next/static/') || /\.(png|svg|ico|woff2?)$/.test(url.pathname)) {
    e.respondWith(
      caches.match(req).then((r) => r || fetch(req).then((res) => {
        if (res.ok) { const copia = res.clone(); caches.open(ESTATICOS).then((c) => c.put(req, copia)) }
        return res
      })),
    )
    return
  }

  if (req.mode === 'navigate' && url.pathname.startsWith('/m')) {
    // Só a página "limpa" é guardada: /m/gasto?id=5 (correção) ou o extrato de outro mês não podem tomar o lugar da página normal.
    const extra = [...url.searchParams.keys()].some((k) => k !== 'ok' && k !== 'erro')
    e.respondWith(
      fetch(req).then((res) => {
        if (res.ok && !res.redirected && !extra) { const copia = res.clone(); caches.open(PAGINAS).then((c) => c.put(url.pathname, copia)) }
        return res
      }).catch(async () => (!url.searchParams.has('id') && (await caches.match(url.pathname))) || (await caches.match('/m')) || new Response(
        '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><body style="background:#04060a;color:#eef2f9;font:18px system-ui;padding:32px">Sem sinal agora. Abra o app de novo quando a internet voltar.',
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      )),
    )
  }
})
