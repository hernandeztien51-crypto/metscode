// Metscode Workers proxy. Deploy to YOUR Cloudflare account:
//   cd worker && npx wrangler deploy   (set a secret: npx wrangler secret put METSCODE_TOKEN)
// Then: metscode route worker https://<your-worker>.workers.dev --token <same token>
// Requests arrive as https://<worker>/<upstream-host>/<path>; only the AI API hosts below are forwarded.
const ALLOWED = /(^|\.)(openai\.com|anthropic\.com|deepseek\.com|groq\.com|openrouter\.ai|mistral\.ai|googleapis\.com|x\.ai|cerebras\.ai|perplexity\.ai|together\.xyz|fireworks\.ai|deepinfra\.com|siliconflow\.(com|cn)|novita\.ai|requesty\.ai|vercel\.sh|aliyuncs\.com|chutes\.ai|hyperbolic\.xyz|nebius\.com|sambanova\.ai|moonshot\.ai|z\.ai|bigmodel\.cn|minimax\.io|opencode\.ai|nvidia\.com|huggingface\.co)$/i

export default {
  async fetch(request, env) {
    if (env.METSCODE_TOKEN && request.headers.get("x-metscode-token") !== env.METSCODE_TOKEN)
      return new Response("unauthorized", { status: 401 })
    const url = new URL(request.url)
    const [, host, ...rest] = url.pathname.split("/")
    if (!host || !ALLOWED.test(host)) return new Response("host not allowed", { status: 403 })
    const upstream = new URL(`https://${host}/${rest.join("/")}${url.search}`)
    const headers = new Headers(request.headers)
    headers.delete("x-metscode-token")
    headers.delete("host")
    return fetch(upstream, { method: request.method, headers, body: request.body, redirect: "follow" })
  },
}
