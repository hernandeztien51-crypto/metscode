// `metscode web`: Metscode in the browser. Chat, models and pools, accounts, usage, studio and team,
// served by this computer. It listens on 127.0.0.1 by default. Every API call needs the session token
// printed at start (it is in the link), and requests whose Host isn't this server are refused, so other
// websites you visit can't drive it. To run it on a server of your own, pass --host 0.0.0.0 --token <long secret>
// and put HTTPS in front (for example a Cloudflare Tunnel). It uses the keys on the machine it runs on.
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { ACCOUNTS, saveKey } from "./accounts.ts"
import { LOCAL_MODELS, TOP_MODELS } from "./catalog.ts"
import { accountViews } from "./commands.ts"
import { ask } from "./runner.ts"
import { generate, MOVES, PROVIDERS as STUDIO, readGallery, ready as studioReady, STUDIO_DIR, STYLES } from "./studio.ts"
import { runTeam, type Mode } from "./team.ts"
import { readUsage, summarize } from "./usage.ts"

const CONFIG_DIR =
  process.env.OPENCODE_CONFIG_DIR ?? path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "metscode")

export function modelList(): { id: string; group: string }[] {
  const out: { id: string; group: string }[] = [
    { id: "pool/auto", group: "Best available, never stops" },
    { id: "pool/free-mix", group: "Best available, never stops" },
    { id: "opencode/deepseek-v4.1-flash-free", group: "Free, no account" },
    { id: "opencode/big-pickle", group: "Free, no account" },
  ]
  try {
    const cfg = JSON.parse(readFileSync(path.join(CONFIG_DIR, "metscode.json"), "utf8"))
    for (const [pid, p] of Object.entries<any>(cfg.providers ?? {})) {
      const group = pid === "pool" ? "Pools (many hosts, one model)" : pid.startsWith("agent-") ? "Agents" : p.name ?? pid
      for (const mid of Object.keys(p.models ?? {})) out.push({ id: `${pid}/${mid}`, group })
    }
  } catch {}
  return out.filter((m, i) => out.findIndex((x) => x.id === m.id) === i)
}

function state() {
  const usage = Object.entries(readUsage()).map(([host, u]) => ({ host, requests: u.requests, limited: u.limited, errors: u.errors, left: summarize(u.headers) }))
  return {
    models: modelList(),
    top: TOP_MODELS,
    local: LOCAL_MODELS,
    accounts: accountViews().map((a) => ({ ...a, env: ACCOUNTS.find((x) => x.id === a.id)?.env ?? [] })),
    usage,
    studio: {
      providers: STUDIO.map((p) => ({ id: p.id, name: p.name, kinds: p.kinds, ready: studioReady(p), needs: p.needs, thirdParty: !!p.thirdParty })),
      styles: Object.keys(STYLES),
      moves: Object.keys(MOVES),
      gallery: readGallery().items.slice(0, 60).map((g) => ({ ...g, url: `/studio/${path.basename(g.file)}` })),
    },
  }
}

const ENVS = new Set(ACCOUNTS.flatMap((a) => a.env))

export function startWeb(opts: { port?: number; host?: string; token?: string } = {}) {
  const host = opts.host ?? "127.0.0.1"
  const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1"
  if (!loopback && (!opts.token || opts.token.length < 16)) throw new Error("To listen beyond this computer, pass --token with a secret of 16+ characters (and put HTTPS in front).")
  const token = opts.token ?? randomBytes(18).toString("base64url")
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } })
  const server = Bun.serve({
    port: opts.port ?? 4141,
    hostname: host,
    idleTimeout: 255,
    async fetch(req) {
      const url = new URL(req.url)
      const reqHost = (req.headers.get("host") ?? "").replace(/:\d+$/, "")
      if (loopback && !["127.0.0.1", "localhost", "[::1]"].includes(reqHost)) return new Response("wrong host", { status: 421 })
      if (url.pathname === "/") return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY", "content-security-policy": "default-src 'self'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" } })
      const given = req.headers.get("x-metscode-token") ?? url.searchParams.get("t")
      if (given !== token) return json({ error: "Open the link Metscode printed (it carries the token)." }, 401)
      if (url.pathname.startsWith("/studio/")) {
        const file = path.join(STUDIO_DIR, path.basename(url.pathname))
        return existsSync(file) ? new Response(Bun.file(file)) : new Response("not found", { status: 404 })
      }
      if (req.method === "GET" && url.pathname === "/api/state") return json(state())
      if (req.method !== "POST") return json({ error: "not found" }, 404)
      const body = (await req.json().catch(() => ({}))) as any
      try {
        switch (url.pathname) {
          case "/api/chat/stream": {
            // NDJSON: one {"text"} line per finished part as the model works, then {"done": answer}.
            const enc = new TextEncoder()
            const abort = new AbortController()
            req.signal.addEventListener("abort", () => abort.abort())
            const stream = new ReadableStream({
              async start(ctl) {
                const send = (v: unknown) => {
                  try {
                    ctl.enqueue(enc.encode(JSON.stringify(v) + "\n"))
                  } catch {}
                }
                const a = await ask(String(body.prompt ?? ""), { model: String(body.model), session: body.session || undefined, agent: body.agent === "build" ? "build" : "plan", title: "Metscode web", signal: abort.signal, onText: (text) => send({ text }) })
                send({ done: a })
                try {
                  ctl.close()
                } catch {}
              },
              cancel() {
                abort.abort()
              },
            })
            return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } })
          }
          case "/api/chat": {
            const a = await ask(String(body.prompt ?? ""), { model: String(body.model), session: body.session || undefined, agent: body.agent === "build" ? "build" : "plan", title: "Metscode web" })
            return json(a)
          }
          case "/api/key": {
            if (!ENVS.has(body.env)) return json({ error: "unknown key name" }, 400)
            saveKey(body.env, body.value ? String(body.value).trim() : undefined)
            return json({ ok: true })
          }
          case "/api/studio":
            return json(await generate({ kind: body.kind === "video" ? "video" : "image", prompt: String(body.prompt ?? ""), style: body.style || undefined, move: body.move || undefined, provider: body.provider || undefined }))
          case "/api/team": {
            const log = await runTeam({ mode: body.mode as Mode, task: String(body.task ?? ""), models: (body.models ?? []).filter(Boolean), rounds: Math.min(Number(body.rounds ?? 2), 5) })
            return json(log)
          }
        }
      } catch (e) {
        return json({ error: (e as Error).message }, 500)
      }
      return json({ error: "not found" }, 404)
    },
  })
  const link = `http://${loopback ? "127.0.0.1" : host}:${server.port}/#t=${token}`
  return { server, token, link }
}

export async function webCmd(args: string[]) {
  const get = (n: string) => {
    const i = args.indexOf(`--${n}`)
    return i >= 0 ? args[i + 1] : undefined
  }
  const { link } = startWeb({ port: get("port") ? Number(get("port")) : undefined, host: get("host"), token: get("token") ?? process.env.METSCODE_WEB_TOKEN })
  console.log(`Metscode web is running. Open: \x1b[1m${link}\x1b[0m\nCtrl+C to stop.`)
  if (!args.includes("--no-open")) (await import("./commands.ts")).openURL(link)
  await new Promise(() => {})
}

const PAGE = /* html */ `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Metscode</title>
<style>
:root{--bg:#f7f6fb;--panel:#fff;--fg:#1d1a2b;--mut:#625b7d;--line:#e3e0ee;--acc:#6b4ee6;--acc-fg:#fff;--ok:#1a7f4b;--warn:#a5590b;--code:#f0eef7}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#0f0d17;--panel:#1a1726;--fg:#ece9f7;--mut:#a29bc0;--line:#2c2840;--acc:#9a82ff;--acc-fg:#120f1d;--ok:#5fd39a;--warn:#f0b35a;--code:#221e33}}
:root[data-theme=dark]{--bg:#0f0d17;--panel:#1a1726;--fg:#ece9f7;--mut:#a29bc0;--line:#2c2840;--acc:#9a82ff;--acc-fg:#120f1d;--ok:#5fd39a;--warn:#f0b35a;--code:#221e33}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
header{display:flex;align-items:center;gap:16px;padding:12px 16px;border-bottom:1px solid var(--line);position:sticky;top:0;background:var(--bg);z-index:2;flex-wrap:wrap}
header b{font-size:18px;letter-spacing:.2px}header b span{color:var(--acc)}
nav{display:flex;gap:4px;flex-wrap:wrap}nav button{background:none;border:0;color:var(--mut);padding:6px 10px;border-radius:8px;font:inherit;cursor:pointer}
nav button.on{background:var(--panel);color:var(--fg);box-shadow:0 0 0 1px var(--line)}
main{max-width:980px;margin:0 auto;padding:16px}section{display:none}section.on{display:block}
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px;margin-bottom:12px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.grow{flex:1;min-width:0}
select,input,textarea{font:inherit;color:var(--fg);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 10px;max-width:100%}
textarea{width:100%;min-height:70px;resize:vertical}button.go{background:var(--acc);color:var(--acc-fg);border:0;border-radius:8px;padding:8px 14px;font:inherit;font-weight:600;cursor:pointer}
button.go:disabled{opacity:.5}button.ghost{background:none;border:1px solid var(--line);color:var(--fg);border-radius:8px;padding:6px 10px;font:inherit;cursor:pointer}
.mut{color:var(--mut);font-size:13px}.ok{color:var(--ok)}.warn{color:var(--warn)}
.msg{white-space:pre-wrap;padding:10px 12px;border-radius:10px;margin:8px 0;background:var(--code)}.msg.me{background:none;border:1px solid var(--line)}
.msg h4{margin:0 0 4px;font-size:13px;color:var(--mut);font-weight:600}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:6px 4px;border-bottom:1px solid var(--line);vertical-align:top}th{font-size:13px;color:var(--mut);font-weight:600}
.acc{display:grid;grid-template-columns:1fr auto;gap:6px 12px;padding:10px 0;border-bottom:1px solid var(--line)}.acc:last-child{border:0}
.pill{font-size:12px;padding:2px 8px;border-radius:99px;border:1px solid var(--line);color:var(--mut);white-space:nowrap}.pill.ok{color:var(--ok);border-color:currentColor}
.gal{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px}.gal figure{margin:0;background:var(--code);border-radius:10px;overflow:hidden}
.gal img,.gal video{width:100%;aspect-ratio:1;object-fit:cover;display:block}.gal figcaption{font-size:12px;padding:6px 8px;color:var(--mut)}
h2{font-size:16px;margin:0 0 8px}a{color:var(--acc)}
@media (max-width:600px){main{padding:12px}.acc{grid-template-columns:1fr}}
</style></head><body>
<header><b><span>Mets</span>code</b><nav id="tabs"></nav><span class="grow"></span><button class="ghost" id="theme">Theme</button></header>
<main>
<section id="chat"><div class="card"><div class="row"><select id="model" class="grow"></select><select id="agent"><option value="plan">Ask (reads only)</option><option value="build">Build (can edit files)</option></select><button class="ghost" id="new">New chat</button></div>
<div id="log"></div><textarea id="prompt" placeholder="Ask anything about your code…"></textarea><div class="row" style="margin-top:8px"><button class="go" id="send">Send</button><span class="mut" id="chatinfo"></span></div></div></section>
<section id="models"><div class="card"><h2>Strongest models</h2><table id="top"></table><p class="mut">Score: BenchLM weighted coding, 2026-12-02. A model with no Metscode id is picked in its provider's own list.</p></div>
<div class="card"><h2>Run at home</h2><table id="local"></table></div><div class="card"><h2>Your models and pools</h2><div id="mine" class="mut"></div></div></section>
<section id="accounts"><div class="card"><h2>Connect accounts</h2><p class="mut">You sign in on each provider's own page. Keys you paste here are saved only on the computer running Metscode.</p><div id="acclist"></div></div></section>
<section id="usage"><div class="card"><h2>Usage today</h2><table id="usetab"></table><p class="mut">Remaining quota appears after a host answers and sends rate-limit headers.</p></div></section>
<section id="studio"><div class="card"><h2>Studio</h2><textarea id="sprompt" placeholder="A lighthouse in a storm at dusk"></textarea>
<div class="row" style="margin-top:8px"><select id="skind"><option value="image">Image</option><option value="video">Video</option></select><select id="sstyle"></select><select id="smove"></select><select id="sprov"></select><button class="go" id="sgo">Create</button></div><p class="mut" id="sinfo"></p></div><div class="gal" id="gal"></div></section>
<section id="team"><div class="card"><h2>Models talking to models</h2><div class="row"><select id="tmode"><option value="debate">Debate</option><option value="review">Write and review</option><option value="delegate">Delegate</option><option value="chat">Group chat</option></select><select id="ta"></select><select id="tb"></select><select id="tc"><option value="">(no third)</option></select></div>
<textarea id="ttask" placeholder="Should this service use SQLite or Postgres?" style="margin-top:8px"></textarea><div class="row" style="margin-top:8px"><button class="go" id="tgo">Start</button><span class="mut" id="tinfo"></span></div><div id="tlog"></div></div></section>
</main>
<script>
const tok=new URLSearchParams(location.hash.slice(1)).get("t")||sessionStorage.getItem("mt")||"";sessionStorage.setItem("mt",tok);history.replaceState(null,"","/");
const $=s=>document.querySelector(s),esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[c]);
const api=(p,b)=>fetch(p,{method:b?"POST":"GET",headers:{"x-metscode-token":tok,"content-type":"application/json"},body:b?JSON.stringify(b):undefined}).then(r=>r.json());
const TABS=[["chat","Chat"],["models","Models"],["accounts","Accounts"],["usage","Usage"],["studio","Studio"],["team","Team"]];
$("#tabs").innerHTML=TABS.map(([id,l])=>'<button data-t="'+id+'">'+l+'</button>').join("");
const show=id=>{document.querySelectorAll("section").forEach(s=>s.classList.toggle("on",s.id===id));document.querySelectorAll("nav button").forEach(b=>b.classList.toggle("on",b.dataset.t===id))};
$("#tabs").onclick=e=>e.target.dataset.t&&show(e.target.dataset.t);show("chat");
$("#theme").onclick=()=>{const r=document.documentElement,d=matchMedia("(prefers-color-scheme: dark)").matches;r.dataset.theme=(r.dataset.theme||(d?"dark":"light"))==="dark"?"light":"dark"};
let S,session="";
const opts=(list,sel)=>{let g="",h="";for(const m of list){if(m.group!==g){h+=(g?"</optgroup>":"")+'<optgroup label="'+esc(m.group)+'">';g=m.group}h+='<option'+(m.id===sel?" selected":"")+'>'+esc(m.id)+'</option>'}return h+"</optgroup>"};
async function load(){S=await api("/api/state");if(S.error){document.body.innerHTML='<main><div class="card">'+esc(S.error)+'</div></main>';return}
$("#model").innerHTML=opts(S.models);$("#ta").innerHTML=opts(S.models);$("#tb").innerHTML=opts(S.models,S.models[1]&&S.models[1].id);$("#tc").innerHTML='<option value="">(no third)</option>'+opts(S.models);
$("#top").innerHTML="<tr><th>#</th><th>Model</th><th>Score</th><th>Use</th></tr>"+S.top.map((m,i)=>"<tr><td>"+(i+1)+"</td><td>"+esc(m.name)+'<div class="mut">'+esc(m.maker)+(m.open?" · open weights":"")+"</div></td><td>"+(m.score||"·")+"</td><td>"+(m.use?"<code>"+esc(m.use)+"</code>":"")+'<div class="mut">'+esc(m.via)+"</div></td></tr>").join("");
$("#local").innerHTML=S.local.map(m=>"<tr><td><code>ollama pull "+esc(m.tag)+"</code></td><td>"+esc(m.name)+'</td><td class="mut">'+esc(m.memory)+"</td></tr>").join("");
$("#mine").textContent=S.models.length+" models: "+S.models.map(m=>m.id).join(", ");
$("#acclist").innerHTML=S.accounts.map(a=>{const st=a.login==="none"?'<span class="pill ok">ready, no account</span>':a.connected?'<span class="pill ok">connected</span>':'<span class="pill">not connected</span>';
let act="";if(a.login==="key"||(a.login==="cli"&&a.env.length))act='<div class="row"><a href="'+esc(a.url)+'" target="_blank" rel="noopener">Get a key</a><input type="password" placeholder="'+esc(a.env[0])+'" data-env="'+esc(a.env[0])+'"><button class="ghost" data-save="'+esc(a.env[0])+'">Save</button>'+(a.connected?'<button class="ghost" data-del="'+esc(a.env[0])+'">Remove</button>':"")+"</div>";
else if(a.login==="oauth")act='<span class="mut">Sign in from a terminal: <code>metscode accounts connect '+esc(a.id)+"</code></span>";else if(a.login==="cli")act='<span class="mut">Its own app signs you in: <code>metscode accounts connect '+esc(a.id)+"</code></span>";else if(a.login==="local")act='<a href="'+esc(a.url)+'" target="_blank" rel="noopener">Download</a>';
return '<div class="acc"><div><b>'+esc(a.name)+"</b>"+(a.thirdParty?' <span class="pill warn">third-party keyless</span>':"")+'<div class="mut">'+esc(a.free)+(a.note?"<br>"+esc(a.note):"")+"</div>"+(a.quota.length?'<div class="ok mut">'+esc(a.quota.join(" · "))+"</div>":"")+"</div><div>"+st+"</div><div>"+act+"</div></div>"}).join("");
$("#usetab").innerHTML="<tr><th>Host</th><th>Requests</th><th>Left</th></tr>"+(S.usage.length?S.usage.map(u=>"<tr><td>"+esc(u.host)+"</td><td>"+u.requests+(u.limited?' <span class="warn">'+u.limited+" limited</span>":"")+'</td><td class="mut">'+esc(u.left.join(" · "))+"</td></tr>").join(""):'<tr><td colspan=3 class="mut">Nothing yet.</td></tr>');
$("#sstyle").innerHTML='<option value="">No style</option>'+S.studio.styles.map(s=>"<option>"+s+"</option>").join("");$("#smove").innerHTML='<option value="">No camera move</option>'+S.studio.moves.map(s=>"<option>"+s+"</option>").join("");
$("#sprov").innerHTML='<option value="">Best connected</option>'+S.studio.providers.map(p=>"<option value="+p.id+(p.ready?"":" disabled")+">"+esc(p.name)+(p.ready?"":" (connect first)")+"</option>").join("");
$("#gal").innerHTML=S.studio.gallery.map(g=>"<figure>"+(g.kind==="video"?'<video src="'+g.url+"?t="+tok+'" controls muted loop></video>':'<img src="'+g.url+"?t="+tok+'" loading="lazy" alt="">')+"<figcaption>"+esc(g.prompt)+"<br>"+esc(g.provider)+" · "+(g.ms/1000).toFixed(1)+"s</figcaption></figure>").join("")}
document.addEventListener("click",async e=>{const s=e.target.dataset.save,d=e.target.dataset.del;if(s){const v=document.querySelector('input[data-env="'+s+'"]').value;if(v){await api("/api/key",{env:s,value:v});load()}}if(d){await api("/api/key",{env:d,value:""});load()}});
const add=(who,text,me)=>{$("#log").insertAdjacentHTML("beforeend",'<div class="msg'+(me?" me":"")+'"><h4>'+esc(who)+"</h4><span></span></div>");$("#log").lastElementChild.lastChild.textContent=text};
$("#new").onclick=()=>{session="";$("#log").innerHTML="";$("#chatinfo").textContent=""};
$("#send").onclick=async()=>{const p=$("#prompt").value.trim();if(!p)return;add("You",p,1);$("#prompt").value="";$("#send").disabled=1;$("#chatinfo").textContent="Thinking…";
add($("#model").value,"");const box=$("#log").lastElementChild;let txt="",a={error:"no answer"};
try{const r=await fetch("/api/chat/stream",{method:"POST",headers:{"content-type":"application/json","x-metscode-token":tok},body:JSON.stringify({model:$("#model").value,prompt:p,session,agent:$("#agent").value})});const rd=r.body.getReader(),dec=new TextDecoder();let buf="";
for(;;){const {value,done}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});let i;while((i=buf.indexOf("\\n"))>=0){const l=buf.slice(0,i);buf=buf.slice(i+1);if(!l)continue;const m=JSON.parse(l);if(m.text!=null){txt+=(txt?"\\n":"")+m.text;box.lastChild.textContent=txt;$("#chatinfo").textContent="Working…"}if(m.done)a=m.done}}}catch(e){a={error:String(e)}}
$("#send").disabled=0;if(a.session)session=a.session;box.lastChild.textContent=a.error&&!txt?"Error: "+a.error:(txt||a.text||"");$("#chatinfo").textContent=a.error?"":(a.ms/1000).toFixed(1)+"s · "+(a.tokens?a.tokens.input+a.tokens.output:0)+" tokens"+(a.cost?" · $"+a.cost.toFixed(4):"")};
$("#sgo").onclick=async()=>{const p=$("#sprompt").value.trim();if(!p)return;$("#sgo").disabled=1;$("#sinfo").textContent="Creating…";const r=await api("/api/studio",{prompt:p,kind:$("#skind").value,style:$("#sstyle").value,move:$("#smove").value,provider:$("#sprov").value});$("#sgo").disabled=0;$("#sinfo").textContent=r.error?"Error: "+r.error:"Made with "+r.provider+" in "+(r.ms/1000).toFixed(1)+"s";load()};
$("#tgo").onclick=async()=>{const t=$("#ttask").value.trim();if(!t)return;$("#tgo").disabled=1;$("#tinfo").textContent="Talking…";$("#tlog").innerHTML="";
const log=await api("/api/team",{mode:$("#tmode").value,task:t,models:[$("#ta").value,$("#tb").value,$("#tc").value]});$("#tgo").disabled=0;$("#tinfo").textContent="";
(Array.isArray(log)?log:[{from:"error",role:"",text:log.error}]).forEach(m=>$("#tlog").insertAdjacentHTML("beforeend",'<div class="msg"><h4>'+esc(m.from)+" · "+esc(m.role)+"</h4>"+esc(m.error?"Error: "+m.error:m.text)+"</div>"))};
load();
</script></body></html>`
