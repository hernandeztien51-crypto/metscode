// Metscode for Android: the screens. Model calls go through pool.js, the agent through agent.js.
;(function () {
  "use strict"
  var N = window.Native
  var CAT = window.METS_CATALOG
  var $ = function (id) { return document.getElementById(id) }

  // ------------------------------------------------------------ platform (Android bridge, or a browser for testing)
  var store = N
    ? { get: function (k) { return N.storeGet(k) }, set: function (k, v) { N.storeSet(k, v) } }
    : { get: function (k) { try { return localStorage.getItem("m:" + k) } catch (e) { return null } }, set: function (k, v) { try { localStorage.setItem("m:" + k, v) } catch (e) {} } }
  var cache = N
    ? { get: function (k) { return N.cacheGet(k) }, set: function (k, v) { N.cacheSet(k, v) } }
    : { get: function (k) { return store.get("c:" + k) }, set: function (k, v) { store.set("c:" + k, v) } }

  var pending = {}
  var seq = 0
  function b64text(s) {
    var bin = atob(s)
    var bytes = new Uint8Array(bin.length)
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return new TextDecoder().decode(bytes)
  }
  window.__net = function (id, kind, status, data) {
    var p = pending[id]
    if (!p) return
    if (kind === "head") {
      p.status = status
      try { p.headers = JSON.parse(data) } catch (e) { p.headers = {} }
      p.req.onHead && p.req.onHead(status, p.headers)
    } else if (kind === "chunk") p.req.onChunk && p.req.onChunk(b64text(data))
    else if (kind === "done") { delete pending[id]; p.resolve({ status: p.status, headers: p.headers }) }
    else if (kind === "error") { delete pending[id]; var e = new Error(data); e.status = 0; p.reject(e) }
  }
  function nativeNet(req) {
    return new Promise(function (resolve, reject) {
      var id = "r" + ++seq
      pending[id] = { req: req, resolve: resolve, reject: reject, status: 0, headers: {} }
      if (req.signal) req.signal.addEventListener("abort", function () { N.httpCancel(id) })
      N.http(id, req.method, req.url, JSON.stringify(req.headers || {}), req.body || "")
    })
  }
  async function fetchNet(req) {
    var res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body || undefined, signal: req.signal })
    var headers = {}
    res.headers.forEach(function (v, k) { headers[k.toLowerCase()] = v })
    req.onHead && req.onHead(res.status, headers)
    if (res.body) {
      var reader = res.body.getReader()
      var dec = new TextDecoder()
      for (;;) {
        var r = await reader.read()
        if (r.done) break
        req.onChunk && req.onChunk(dec.decode(r.value, { stream: true }))
      }
    }
    return { status: res.status, headers: headers }
  }
  function unwrap(s) {
    var o = JSON.parse(s)
    if (!o.ok) throw new Error(o.error)
    return o.value
  }
  var runs = {}
  window.__run = function (id, code, out) {
    var r = runs[id]
    delete runs[id]
    if (r) r({ code: code, out: b64text(out) })
  }
  var mem = {}
  var fs = N
    ? {
        list: function (p) { return unwrap(N.fsList(p)) },
        read: function (p) { return unwrap(N.fsRead(p)) },
        write: function (p, c) { unwrap(N.fsWrite(p, c)) },
        remove: function (p) { return unwrap(N.fsDelete(p)) },
        run: function (cmd) { return new Promise(function (res) { var id = "x" + ++seq; runs[id] = res; N.run(id, cmd) }) },
      }
    : {
        list: function () { return Object.keys(mem).sort().join("\n") || "(empty)" },
        read: function (p) { if (!(p in mem)) throw new Error("No such file: " + p); return mem[p] },
        write: function (p, c) { mem[p] = c },
        remove: function (p) { delete mem[p]; return "true" },
        run: function (cmd) { return Promise.resolve({ code: 127, out: "no shell in a browser preview: " + cmd }) },
      }
  var info = {}
  try { info = N ? JSON.parse(N.info()) : { version: "preview", device: navigator.userAgent } } catch (e) {}

  var pool = MetsPool.createPool({ catalog: CAT, net: N ? nativeNet : fetchNet, store: store, cache: cache })

  // ------------------------------------------------------------ state
  function load(k, d) { try { var v = store.get(k); return v ? JSON.parse(v) : d } catch (e) { return d } }
  function save(k, v) { store.set(k, JSON.stringify(v)) }
  var settings = load("settings", {})
  function setSetting(k, v) { settings[k] = v; save("settings", settings) }
  var chat = load("chat", { messages: [] })
  var agentLog = load("agentLog", { history: [], items: [] })
  var current = { model: settings.model || "pool/auto", effort: settings.effort || "" }

  function toast(text) {
    var t = $("toast")
    t.textContent = text
    t.hidden = false
    clearTimeout(toast.t)
    toast.t = setTimeout(function () { t.hidden = true }, 2400)
  }

  // ------------------------------------------------------------ markdown (escaped first; only http(s) links)
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] }) }
  function inline(s) {
    return s
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>")
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>')
  }
  function md(text) {
    var out = []
    var parts = String(text).split(/```/)
    for (var i = 0; i < parts.length; i++) {
      if (i % 2) {
        var nl = parts[i].indexOf("\n")
        var code = nl >= 0 ? parts[i].slice(nl + 1) : parts[i]
        out.push('<pre><button class="copy">copy</button><code>' + esc(code.replace(/\n$/, "")) + "</code></pre>")
        continue
      }
      var lines = esc(parts[i]).split("\n")
      var list = null
      var para = []
      var flush = function () {
        if (para.length) out.push("<p>" + inline(para.join("<br>")) + "</p>")
        para = []
      }
      var closeList = function () { if (list) { out.push("</" + list + ">"); list = null } }
      for (var j = 0; j < lines.length; j++) {
        var l = lines[j]
        var m
        if ((m = /^\s*[-*•]\s+(.*)$/.exec(l))) { flush(); if (list !== "ul") { closeList(); out.push("<ul>"); list = "ul" } out.push("<li>" + inline(m[1]) + "</li>") }
        else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(l))) { flush(); if (list !== "ol") { closeList(); out.push("<ol>"); list = "ol" } out.push("<li>" + inline(m[1]) + "</li>") }
        else if ((m = /^#{1,6}\s+(.*)$/.exec(l))) { flush(); closeList(); out.push("<h3>" + inline(m[1]) + "</h3>") }
        else if (!l.trim()) { flush(); closeList() }
        else { closeList(); para.push(l) }
      }
      flush()
      closeList()
    }
    return out.join("")
  }
  document.addEventListener("click", function (e) {
    var t = e.target
    if (t.classList && t.classList.contains("copy")) {
      var code = t.parentNode.querySelector("code").textContent
      if (navigator.clipboard) navigator.clipboard.writeText(code).then(function () { toast("Copied") }, function () { toast("Couldn't copy") })
      return
    }
    var a = t.closest && t.closest("a[href]")
    if (a && /^https?:/.test(a.getAttribute("href"))) {
      e.preventDefault()
      if (N) N.openUrl(a.getAttribute("href"))
      else window.open(a.getAttribute("href"), "_blank")
    }
  })

  // ------------------------------------------------------------ shared message view
  function modelName(id) {
    if (id === "pool/auto") return "Auto"
    var p = CAT.pools[id.replace(/^pool\//, "")]
    return p ? p.name.replace(/\s*\(.*\)$/, "") : id
  }
  function metaLine(r) {
    if (!r) return ""
    if (r.cached) return "saved answer · 0 ms · no request"
    var s = (r.hostName || r.host) + " · " + r.model + " · " + (r.ms / 1000).toFixed(1) + " s"
    var failed = (r.tried || []).filter(function (t) { return !t.ok }).length
    if (failed) s += " · skipped " + failed + " busy host" + (failed > 1 ? "s" : "")
    return s
  }
  function bubble(log, role, text, meta) {
    var d = document.createElement("div")
    d.className = "msg " + (role === "user" ? "user" : "bot")
    if (role === "user") d.textContent = text
    else d.innerHTML = '<div class="body">' + md(text) + "</div>" + (meta ? '<div class="meta">' + esc(meta) + "</div>" : "")
    log.appendChild(d)
    log.scrollTop = log.scrollHeight
    return d
  }
  function emptyState(log, title, text, prompts, onPick) {
    var d = document.createElement("div")
    d.className = "empty"
    d.innerHTML = "<b>" + esc(title) + "</b>" + esc(text) + '<div class="suggest"></div>'
    prompts.forEach(function (p) {
      var b = document.createElement("button")
      b.textContent = p
      b.onclick = function () { onPick(p) }
      d.querySelector(".suggest").appendChild(b)
    })
    log.appendChild(d)
  }
  function grow(t) {
    t.addEventListener("input", function () { t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.4) + "px" })
  }

  // a streamed answer into one bubble, repainted at most once per frame
  function streamInto(el) {
    var text = ""
    var think = ""
    var queued = false
    var body = el.querySelector(".body")
    var finished = false
    function paint() {
      queued = false
      if (finished) return
      body.innerHTML = (think ? '<details class="think"><summary>Thinking</summary><div>' + esc(think) + "</div></details>" : "") + md(text)
      body.classList.add("cursor")
      var log = el.parentNode
      if (log && log.scrollHeight - log.scrollTop - log.clientHeight < 160) log.scrollTop = log.scrollHeight
    }
    function later() { if (!queued) { queued = true; requestAnimationFrame(paint) } }
    return {
      delta: function (d) { text += d; later() },
      reasoning: function (d) { think += d; later() },
      reset: function () { text = ""; think = ""; later() },
      text: function () { return text },
      done: function (meta, err) {
        finished = true
        body.classList.remove("cursor")
        body.innerHTML = (think ? '<details class="think"><summary>Thinking</summary><div>' + esc(think) + "</div></details>" : "") + md(text || (err ? "" : "(no text)"))
        if (err) { el.classList.add("err"); body.innerHTML += "<p>" + esc(err) + "</p>" }
        var m = document.createElement("div")
        m.className = "meta"
        m.textContent = meta || ""
        el.appendChild(m)
        return m
      },
    }
  }

  // ------------------------------------------------------------ chat
  var chatBusy = null
  function renderChat() {
    var log = $("chatLog")
    log.innerHTML = ""
    if (!chat.messages.length) {
      emptyState(log, "Ask anything", "Free models answer right away, no account needed. Metscode picks the best one that's free now and moves to the next host if one is busy.", [
        "Explain this error: TypeError: Cannot read properties of undefined",
        "Write a Python script that renames photos by the date they were taken",
        "What's the difference between a process and a thread?",
      ], function (p) { $("chatInput").value = p; sendChat() })
      return
    }
    chat.messages.forEach(function (m) { bubble(log, m.role, m.content, m.meta) })
  }
  async function sendChat() {
    var input = $("chatInput")
    var text = input.value.trim()
    if (!text || chatBusy) return
    input.value = ""
    input.style.height = ""
    if (!chat.messages.length) $("chatLog").innerHTML = ""
    chat.messages.push({ role: "user", content: text })
    bubble($("chatLog"), "user", text)
    var el = bubble($("chatLog"), "assistant", "")
    var s = streamInto(el)
    var ctl = new AbortController()
    chatBusy = ctl
    busyButton("chatSend", true)
    var msgs = chat.messages.slice(-40).map(function (m) { return { role: m.role, content: m.content } })
    try {
      var r = await pool.chat({ model: current.model, effort: current.effort || undefined, messages: msgs, signal: ctl.signal }, { delta: s.delta, reasoning: s.reasoning, reset: s.reset })
      var meta = metaLine(r)
      s.done(meta)
      chat.messages.push({ role: "assistant", content: r.content, meta: meta })
    } catch (e) {
      var partial = s.text()
      s.done("", e.message === "Stopped" ? "Stopped." : e.message)
      if (partial) chat.messages.push({ role: "assistant", content: partial, meta: "stopped" })
      else chat.messages.pop()
      if (e.setup) toast("Open Accounts to add a free key")
    }
    chatBusy = null
    busyButton("chatSend", false)
    save("chat", chat)
  }
  function busyButton(id, busy) {
    var b = $(id)
    b.classList.toggle("stop", busy)
    b.textContent = busy ? "■" : "➤"
    b.setAttribute("aria-label", busy ? "Stop" : "Send")
  }

  // ------------------------------------------------------------ agent
  var agentBusy = null
  function toolCard(log, name, args, result) {
    var d = document.createElement("details")
    d.className = "tool"
    var what = args.path || args.command || ""
    d.innerHTML = "<summary>" + esc(name.replace("_", " ")) + " <code>" + esc(String(what).slice(0, 80)) + "</code></summary><pre><code>" + esc(String(result).slice(0, 4000)) + "</code></pre>"
    log.appendChild(d)
    log.scrollTop = log.scrollHeight
  }
  function renderAgent() {
    var log = $("agentLog")
    log.innerHTML = ""
    if (!agentLog.items.length) {
      emptyState(log, "Coding agent", "It reads and writes files in its own folder on this phone and asks before it runs any command.", [
        "Make a small HTML page with a working tip calculator",
        "Write a shell script that counts lines in every file here",
        "Create a README for a todo app and a todo.md with five tasks",
      ], function (p) { $("agentInput").value = p; sendAgent() })
      return
    }
    agentLog.items.forEach(function (it) {
      if (it.kind === "tool") toolCard(log, it.name, it.args, it.result)
      else bubble(log, it.role, it.content, it.meta)
    })
  }
  function approveCard(command) {
    return new Promise(function (resolve) {
      var log = $("agentLog")
      var d = document.createElement("div")
      d.className = "approve"
      d.innerHTML = "<b>Run this command?</b><pre><code>" + esc(command) + '</code></pre><div class="row"><button class="btn primary">Allow</button><button class="btn">Don\'t run</button></div>'
      var bs = d.querySelectorAll("button")
      bs[0].onclick = function () { d.remove(); resolve(true) }
      bs[1].onclick = function () { d.remove(); resolve(false) }
      log.appendChild(d)
      log.scrollTop = log.scrollHeight
    })
  }
  async function sendAgent() {
    var input = $("agentInput")
    var text = input.value.trim()
    if (!text || agentBusy) return
    input.value = ""
    input.style.height = ""
    var log = $("agentLog")
    if (!agentLog.items.length) log.innerHTML = ""
    agentLog.history.push({ role: "user", content: text })
    agentLog.items.push({ role: "user", content: text })
    bubble(log, "user", text)
    var ctl = new AbortController()
    agentBusy = ctl
    busyButton("agentSend", true)
    var el = bubble(log, "assistant", "")
    var s = streamInto(el)
    var calls = 0
    try {
      var r = await MetsAgent.runAgent(pool, fs, agentLog.history, { model: current.model, effort: current.effort || undefined, signal: ctl.signal, settings: settings }, {
        // s is replaced after each tool call, so look it up on every chunk
        delta: function (d) { s.delta(d) },
        reasoning: function (d) { s.reasoning(d) },
        reset: function () { s.reset() },
        approve: function (cmd) {
          var hide = !s.text()
          if (hide) el.style.display = "none"
          return Promise.resolve(approveCard(cmd)).then(function (v) { el.style.display = ""; return v })
        },
        tool: function (name, args, result) {
          calls++
          var said = s.text()
          if (said) agentLog.items.push({ role: "assistant", content: said })
          s.done("")
          if (!said) el.remove()
          agentLog.items.push({ kind: "tool", name: name, args: args, result: String(result).slice(0, 4000) })
          toolCard(log, name, args, result)
          el = bubble(log, "assistant", "")
          s = streamInto(el)
        },
      })
      var meta = metaLine(r) + (calls ? " · " + calls + " tool call" + (calls > 1 ? "s" : "") : "")
      s.done(meta)
      agentLog.items.push({ role: "assistant", content: r.content, meta: meta })
    } catch (e) {
      s.done("", e.message === "Stopped" ? "Stopped." : e.message)
    }
    agentBusy = null
    busyButton("agentSend", false)
    if (agentLog.history.length > 80) agentLog.history = agentLog.history.slice(-80)
    if (agentLog.items.length > 200) agentLog.items = agentLog.items.slice(-200)
    save("agentLog", agentLog)
  }
  function showFiles() {
    var list
    try { list = fs.list(".") } catch (e) { list = e.message }
    openSheet("<h2>Workspace files</h2><p class=\"mut\">" + esc(info.workspace || "in this preview, files live in memory") + "</p><pre><code>" + esc(list) + "</code></pre>" + (N ? '<div class="row"><button class="btn" id="shareList">Share list</button></div>' : ""))
    var b = $("shareList")
    if (b) b.onclick = function () { N.share(list) }
  }

  // ------------------------------------------------------------ sheets: model and effort
  function openSheet(html) { $("sheetBody").innerHTML = html; $("sheet").hidden = false }
  function closeSheet() { $("sheet").hidden = true }
  $("sheet").addEventListener("click", function (e) { if (e.target.id === "sheet") closeSheet() })
  function modelSheet() {
    var rows = pool.status()
    var head = rows.shift()
    rows.sort(function (x, y) { return (y.ready > 0) - (x.ready > 0) })
    rows.unshift(head)
    var html = "<h2>Model</h2><p class=\"mut\">Each one runs on several hosts. The count is how many you can use now.</p>"
    rows.forEach(function (m) {
      var ready = m.ready - m.resting
      var tag = m.ready === 0 ? '<span class="pill bad">add a key</span>' : '<span class="pill ' + (ready ? "good" : "warn") + '">' + ready + " of " + m.hosts + " hosts</span>"
      html += '<button class="opt' + (m.id === current.model ? " on" : "") + '" data-model="' + esc(m.id) + '"><span>' + esc(m.name.replace(/\s*\(.*\)$/, "")) + "</span>" + tag + "</button>"
    })
    openSheet(html)
    Array.prototype.forEach.call(document.querySelectorAll("[data-model]"), function (b) {
      b.onclick = function () { current.model = b.dataset.model; setSetting("model", current.model); paintHeader(); closeSheet() }
    })
  }
  var EFFORTS = [["", "Default"], ["low", "Low: fastest"], ["medium", "Medium"], ["high", "High: thinks longer"], ["off", "Off: no thinking"]]
  function effortSheet() {
    var html = "<h2>Thinking effort</h2><p class=\"mut\">Sent to each host in its own format. Hosts that don't support it ignore it.</p>"
    EFFORTS.forEach(function (e) { html += '<button class="opt' + (e[0] === current.effort ? " on" : "") + '" data-effort="' + e[0] + '"><span>' + e[1] + "</span></button>" })
    openSheet(html)
    Array.prototype.forEach.call(document.querySelectorAll("[data-effort]"), function (b) {
      b.onclick = function () { current.effort = b.dataset.effort; setSetting("effort", current.effort); paintHeader(); closeSheet() }
    })
  }
  function paintHeader() {
    $("modelBtn").textContent = modelName(current.model)
    $("effortBtn").textContent = "effort: " + (current.effort || "default")
  }

  // ------------------------------------------------------------ accounts
  function renderAccounts() {
    var keys = load("keys", {})
    var box = $("accountList")
    box.innerHTML = ""
    var order = function (a) { return a.login === "none" ? 0 : a.login === "local" ? 2 : 1 }
    CAT.accounts
      .filter(function (a) { return a.kind === "chat" })
      .sort(function (a, b) { return order(a) - order(b) })
      .forEach(function (a) {
        var has = a.env.some(function (e) { return keys[e] })
        var free = Object.keys(CAT.hosts).some(function (id) { var h = CAT.hosts[id]; return (h.publicKey || h.anonymous) && h.env.some(function (e) { return a.env.indexOf(e) >= 0 }) })
        var state = a.login === "none" || (free && !has) ? '<span class="pill good">works now' + (free && a.login !== "none" ? ", key optional" : "") + "</span>" : a.login === "local" ? (settings.local ? '<span class="pill good">on</span>' : '<span class="pill">off</span>') : has ? '<span class="pill good">key saved</span>' : '<span class="pill">no key</span>'
        var d = document.createElement("div")
        d.className = "card"
        var html = '<div class="head"><b>' + esc(a.name) + "</b>" + state + "</div>"
        if (a.free) html += '<div class="mut">' + esc(a.free) + "</div>"
        if (a.note) html += '<div class="mut">' + esc(a.note) + "</div>"
        if (a.login === "key" && a.env.length) {
          html += '<div class="keyrow"><input type="password" autocomplete="off" placeholder="' + esc(has ? "saved (paste to replace)" : "paste key") + '"><button class="btn primary">Save</button></div>'
          html += '<div class="row">' + (a.url ? '<a href="' + esc(a.url) + '">Get a key on their site</a>' : "") + (has ? ' <button class="link" data-remove>Remove key</button>' : "") + "</div>"
        } else if (a.login === "local") {
          html += '<div class="row"><button class="btn" data-local>' + (settings.local ? "Turn off" : "Use models on this phone") + '</button></div><div class="mut">For Ollama or LM Studio running on this phone, for example Ollama in Termux on 127.0.0.1:11434.</div>'
        }
        d.innerHTML = html
        var save1 = d.querySelector(".btn.primary")
        if (save1)
          save1.onclick = function () {
            var v = d.querySelector("input").value.trim()
            if (!v) return toast("Paste the key first")
            var k = load("keys", {})
            k[a.env[0]] = v
            save("keys", k)
            toast("Saved. " + a.name + " is in your pool now.")
            renderAccounts()
          }
        var rm = d.querySelector("[data-remove]")
        if (rm)
          rm.onclick = function () {
            var k = load("keys", {})
            a.env.forEach(function (e) { delete k[e] })
            save("keys", k)
            renderAccounts()
          }
        var loc = d.querySelector("[data-local]")
        if (loc) loc.onclick = function () { setSetting("local", !settings.local); renderAccounts() }
        box.appendChild(d)
      })
  }

  // ------------------------------------------------------------ usage
  function ago(ms) {
    if (ms < 60000) return Math.ceil(ms / 1000) + " s"
    if (ms < 3600000) return Math.ceil(ms / 60000) + " min"
    return (ms / 3600000).toFixed(1) + " h"
  }
  function renderUsage() {
    var rows = pool.status()
    var head = rows.shift()
    rows.sort(function (x, y) { return (y.ready > 0) - (x.ready > 0) })
    rows.unshift(head)
    var html = "<table><tr><th>Model</th><th>Ready</th><th>Resting</th></tr>"
    rows.forEach(function (m) { html += "<tr><td>" + esc(m.name) + "</td><td>" + (m.ready - m.resting) + " / " + m.hosts + "</td><td>" + (m.resting || "") + "</td></tr>" })
    html += "</table>"
    var u = pool.usage()
    var speed = pool.speed()
    var hosts = Object.keys(u)
    html += "<h2 style=\"margin-top:18px\">Hosts used on this phone</h2>"
    if (!hosts.length) html += '<p class="mut">Nothing yet. Each request is counted here.</p>'
    else {
      html += "<table><tr><th>Host</th><th>Asked</th><th>OK</th><th>Busy</th><th>Speed</th></tr>"
      hosts.forEach(function (h) {
        var ms = Object.keys(speed).filter(function (k) { return k.split("#")[0].split("|")[0] === h }).map(function (k) { return speed[k] })
        var best = ms.length ? Math.min.apply(null, ms) : null
        var name = CAT.hosts[h] ? CAT.hosts[h].name : h
        html += "<tr><td>" + esc(name) + "</td><td>" + u[h].requests + "</td><td>" + u[h].ok + "</td><td>" + ((u[h].limited || 0) + (u[h].errors || 0)) + "</td><td>" + (best === null ? "" : (best / 1000).toFixed(1) + " s") + "</td></tr>"
      })
      html += "</table>"
    }
    var bench = pool.bench()
    var now = Date.now()
    var resting = Object.keys(bench).filter(function (k) { return bench[k] > now })
    if (resting.length) {
      html += '<h2 style="margin-top:18px">Resting now</h2><p class="mut">Out of quota or failing, skipped until then.</p><table>'
      resting.forEach(function (k) { html += "<tr><td>" + esc(k.replace("|", " · ")) + "</td><td>" + ago(bench[k] - now) + "</td></tr>" })
      html += "</table>"
    }
    $("usageBox").innerHTML = html
  }

  // ------------------------------------------------------------ settings
  function renderSettings() {
    var html = ""
    function toggle(key, label, help, dflt) {
      var on = settings[key] === undefined ? dflt : settings[key]
      html += '<label class="toggle"><span>' + esc(label) + '<br><span class="mut">' + esc(help) + '</span></span><input type="checkbox" data-set="' + key + '"' + (on ? " checked" : "") + "></label>"
    }
    toggle("fastestFirst", "Fastest host first", "For each model, try the host that answered quickest on this phone first.", true)
    toggle("cache", "Save answers", "Ask the same thing again and get the saved answer instantly, with no request. Kept one day.", true)
    toggle("autoRun", "Run agent commands without asking", "Off: you tap Allow for every command.", false)
    toggle("local", "Models on this phone", "Ollama or LM Studio on 127.0.0.1, for example in Termux.", false)
    html += '<div class="row" style="flex-wrap:wrap"><button class="btn" id="clearCache">Clear saved answers</button><button class="btn" id="clearChat">Clear chat</button><button class="btn" id="clearAgent">Clear agent history</button></div>'
    html += '<h2 style="margin-top:18px">With Termux</h2><p class="mut">Running <code>metscode web</code> in Termux gives the full desktop Metscode (your configured providers, studio, team). It prints a link with a session token; open that link in your browser.</p>'
    html += '<h2 style="margin-top:18px">About</h2><p class="mut">Metscode ' + esc(info.version || "") + (info.device ? " on " + esc(info.device) + (info.sdk ? ", Android SDK " + info.sdk : "") : "") + '. Catalog ' + esc(CAT.generated) + ". Your messages go only to the host that answers them; third-party keyless hosts are labeled under Accounts. Keys and chats stay in this app's private storage.</p>"
    html += '<p><a href="https://github.com/hernandeztien51-crypto/metscode">Source on GitHub</a></p>'
    $("settingsBox").innerHTML = html
    Array.prototype.forEach.call(document.querySelectorAll("[data-set]"), function (c) { c.onchange = function () { setSetting(c.dataset.set, c.checked) } })
    $("clearCache").onclick = function () { var n = N ? N.cacheClear() : 0; toast("Cleared " + n + " saved answers") }
    $("clearChat").onclick = function () { chat = { messages: [] }; save("chat", chat); renderChat(); toast("Chat cleared") }
    $("clearAgent").onclick = function () { agentLog = { history: [], items: [] }; save("agentLog", agentLog); renderAgent(); toast("Agent history cleared") }
  }

  // ------------------------------------------------------------ tabs, back button, start
  var view = "chat"
  function show(v) {
    view = v
    Array.prototype.forEach.call(document.querySelectorAll(".view"), function (s) { s.classList.toggle("on", s.id === "view-" + v) })
    Array.prototype.forEach.call(document.querySelectorAll("#tabs button"), function (b) { b.classList.toggle("on", b.dataset.view === v) })
    if (v === "accounts") renderAccounts()
    if (v === "usage") renderUsage()
    if (v === "settings") renderSettings()
  }
  Array.prototype.forEach.call(document.querySelectorAll("#tabs button"), function (b) { b.onclick = function () { show(b.dataset.view) } })
  window.metsBack = function () {
    if (!$("sheet").hidden) { closeSheet(); return true }
    if (view !== "chat") { show("chat"); return true }
    return false
  }
  $("modelBtn").onclick = modelSheet
  $("effortBtn").onclick = effortSheet
  $("filesBtn").onclick = showFiles
  $("newBtn").onclick = function () {
    if (view === "agent") { if (agentBusy) return; agentLog = { history: [], items: [] }; save("agentLog", agentLog); renderAgent() }
    else { if (chatBusy) return; chat = { messages: [] }; save("chat", chat); show("chat"); renderChat() }
  }
  function wire(formId, inputId, send, busy) {
    var input = $(inputId)
    grow(input)
    $(formId).addEventListener("submit", function (e) {
      e.preventDefault()
      var b = busy()
      if (b) b.abort()
      else send()
    })
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey && !/Android/.test(navigator.userAgent)) { e.preventDefault(); send() }
    })
  }
  wire("chatForm", "chatInput", sendChat, function () { return chatBusy })
  wire("agentForm", "agentInput", sendAgent, function () { return agentBusy })
  paintHeader()
  renderChat()
  renderAgent()
  window.addEventListener("pagehide", function () { pool.flush() })
  document.addEventListener("visibilitychange", function () { if (document.hidden) pool.flush() })
  window.__metscode = { pool: pool, show: show, settings: settings }
})()
