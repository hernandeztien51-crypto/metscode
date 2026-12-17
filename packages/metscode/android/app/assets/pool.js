// Metscode pool for the Android app: the same idea as `pool/auto` in the CLI, in plain JavaScript.
// One model name, many hosts. A host that is out of quota, slow, or turns a key down is skipped
// until its own reset time, the fastest host for a model goes first, and a repeat question is
// answered from the phone with no request at all.
//
// Works in the app's WebView (network through the Android bridge, so no browser CORS limits) and
// under Bun for tests (network through fetch). Nothing here dodges a host's limits: each host is
// used with its own documented free tier, its public key, or the key you pasted in.
;(function (root) {
  "use strict"

  var RETRYABLE = { 408: 1, 409: 1, 425: 1, 429: 1, 500: 1, 502: 1, 503: 1, 504: 1, 520: 1, 522: 1, 524: 1, 529: 1 }
  var DAY = 86400000
  var MAX_WAIT = DAY

  function baseId(hostId) {
    var i = hostId.indexOf("#")
    return i < 0 ? hostId : hostId.slice(0, i)
  }

  // ---- durations and rate-limit headers (same rules as the CLI's quota.ts) ----
  function parseDuration(v, now) {
    if (v === undefined || v === null || v === "") return undefined
    v = String(v).trim()
    if (/^\d+(\.\d+)?$/.test(v)) {
      var n = Number(v)
      if (n > 1e12) return Math.max(0, n - now) // epoch ms
      if (n > 1e9) return Math.max(0, n * 1000 - now) // epoch seconds
      return n * 1000
    }
    var total = 0
    var matched = false
    var re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g
    var m
    while ((m = re.exec(v))) {
      matched = true
      var x = Number(m[1])
      total += m[2] === "ms" ? x : m[2] === "s" ? x * 1000 : m[2] === "m" ? x * 60000 : x * 3600000
    }
    if (matched) return total
    var t = Date.parse(v)
    if (!isNaN(t)) return Math.max(0, t - now)
    return undefined
  }

  function first(list) {
    for (var i = 0; i < list.length; i++) if (list[i] !== undefined) return list[i]
    return undefined
  }

  function header(h, names) {
    for (var i = 0; i < names.length; i++) {
      var v = h[names[i]]
      if (v !== undefined && v !== null && v !== "") return v
    }
    return undefined
  }

  function readQuota(h, status, now) {
    var out = {}
    var day = header(h, ["x-ratelimit-remaining-requests-day"])
    var left = header(h, ["x-ratelimit-remaining-requests", "x-ratelimit-remaining", "ratelimit-remaining"])
    var limit = header(h, ["x-ratelimit-limit-requests", "x-ratelimit-limit", "ratelimit-limit"])
    if (left !== undefined && !isNaN(Number(left))) out.left = Number(left)
    if (limit !== undefined && !isNaN(Number(limit))) out.limit = Number(limit)
    var tokensLeft = header(h, ["x-ratelimit-remaining-tokens"])
    var dayOut = day !== undefined && Number(day) <= 0
    var reqOut = out.left !== undefined && out.left <= 0
    var tokOut = tokensLeft !== undefined && Number(tokensLeft) <= 0
    if (status === 429 || dayOut || reqOut || tokOut) {
      var ms = header(h, ["retry-after-ms"])
      out.waitMs = first([
        ms !== undefined ? parseDuration(ms + "ms", now) : undefined,
        parseDuration(header(h, ["retry-after"]), now),
        dayOut ? parseDuration(header(h, ["x-ratelimit-reset-requests-day"]), now) : undefined,
        tokOut && !reqOut ? parseDuration(header(h, ["x-ratelimit-reset-tokens"]), now) : undefined,
        parseDuration(header(h, ["x-ratelimit-reset-requests", "x-ratelimit-reset", "ratelimit-reset"]), now),
      ])
    }
    return out
  }

  // ---- a small, fast string hash for the answer cache (two 53-bit halves) ----
  function cyrb53(str, seed) {
    var h1 = 0xdeadbeef ^ seed
    var h2 = 0x41c6ce57 ^ seed
    for (var i = 0; i < str.length; i++) {
      var ch = str.charCodeAt(i)
      h1 = Math.imul(h1 ^ ch, 2654435761)
      h2 = Math.imul(h2 ^ ch, 1597334677)
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
  }
  function hash(str) {
    return cyrb53(str, 1) + cyrb53(str, 7) + str.length.toString(36)
  }

  // ---- write the effort level into the body in each host's own dialect ----
  function applyEffort(body, style, level) {
    delete body.reasoning_effort
    if (!level || style === "none") return body
    if (level === "none" || level === "off") {
      if (style === "thinking") body.thinking = { type: "disabled" }
      if (style === "openrouter") body.reasoning = { enabled: false }
    } else if (style === "openrouter") body.reasoning = { effort: level === "max" ? "high" : level }
    else if (style === "thinking") {
      body.thinking = { type: "enabled" }
      body.reasoning_effort = level
    } else body.reasoning_effort = level
    return body
  }

  function HostError(status, message) {
    var e = new Error(message)
    e.status = status
    return e
  }

  /**
   * opts.catalog  the catalog.json the CLI writes (hosts, pools, chain, accounts)
   * opts.net      function({method,url,headers,body,onChunk,signal}) -> Promise<{status, headers}>
   *               headers are lower-case keys; onChunk(text) gets the body as it arrives
   * opts.store    {get(key) -> string|null, set(key, string)} for keys, settings, bench and speed
   * opts.cache    {get(key) -> string|null, set(key, string)} for saved answers (null: no cache)
   * opts.now      clock, for tests
   */
  function createPool(opts) {
    var catalog = opts.catalog
    var net = opts.net
    var store = opts.store
    var cache = opts.cache || null
    var now = opts.now || function () { return Date.now() }
    var autoModels = {}

    function readJSON(key, fallback) {
      try {
        var v = store.get(key)
        return v ? JSON.parse(v) : fallback
      } catch (e) {
        return fallback
      }
    }
    var bench = readJSON("bench", {})
    var speed = readJSON("speed", {})
    var usage = readJSON("usage", {})
    var dirty = false
    function save() {
      if (dirty) return
      dirty = true
      setTimeout(flush, 200)
    }
    function flush() {
      dirty = false
      var t = now()
      for (var k in bench) if (bench[k] <= t) delete bench[k]
      store.set("bench", JSON.stringify(bench))
      store.set("speed", JSON.stringify(speed))
      store.set("usage", JSON.stringify(usage))
    }

    function settings() {
      return readJSON("settings", {})
    }
    function keys() {
      return readJSON("keys", {})
    }
    function keyFor(hostId) {
      var h = catalog.hosts[baseId(hostId)]
      if (!h) return undefined
      var k = keys()
      for (var i = 0; i < h.env.length; i++) if (k[h.env[i]]) return k[h.env[i]]
      return h.publicKey
    }
    function usable(hostId) {
      var h = catalog.hosts[baseId(hostId)]
      if (!h) return false
      var s = settings()
      if (h.local && !s.local) return false
      if ((s.off || []).indexOf(baseId(hostId)) >= 0) return false
      return !!(h.keyless || h.anonymous || keyFor(hostId))
    }

    /** The hosts a model name expands to, in the order they are tried. */
    function route(model) {
      var id = model.indexOf("pool/") === 0 ? model.slice(5) : model
      var pools = id === "auto" ? catalog.chain : [id]
      var out = []
      for (var p = 0; p < pools.length; p++) {
        var def = catalog.pools[pools[p]]
        if (!def) continue
        for (var hid in def.hosts) out.push({ id: hid, host: baseId(hid), model: def.hosts[hid], group: pools[p] })
      }
      return out
    }

    function order(model) {
      var s = settings()
      var all = route(model).filter(function (r) { return usable(r.id) })
      var t = now()
      var k = function (r) { return r.id + "|" + r.model }
      var fresh = all.filter(function (r) { return !(bench[k(r)] > t) })
      var benched = all.filter(function (r) { return bench[k(r)] > t }).sort(function (a, b) { return bench[k(a)] - bench[k(b)] })
      if (s.fastestFirst !== false) {
        var keep = s.keepOrder || ["free-mix"]
        var out = []
        var run = []
        var flushRun = function () {
          if (run.length > 1 && keep.indexOf(run[0].group) < 0) {
            run = run
              .map(function (r, i) { return { r: r, i: i } })
              .sort(function (a, b) {
                var sa = speed[k(a.r)] === undefined ? -1 : speed[k(a.r)]
                var sb = speed[k(b.r)] === undefined ? -1 : speed[k(b.r)]
                return sa - sb || a.i - b.i
              })
              .map(function (x) { return x.r })
          }
          out.push.apply(out, run)
          run = []
        }
        for (var i = 0; i < fresh.length; i++) {
          if (run.length && run[0].group !== fresh[i].group) flushRun()
          run.push(fresh[i])
        }
        flushRun()
        fresh = out
      }
      return fresh.concat(benched)
    }

    function benchFor(r, ms) {
      var key = r.id + "|" + r.model
      var until = now() + Math.min(ms, MAX_WAIT)
      if (!(bench[key] >= until)) bench[key] = until
      save()
    }
    function count(r, field) {
      var u = (usage[r.host] = usage[r.host] || { requests: 0, ok: 0, limited: 0, errors: 0 })
      u[field] = (u[field] || 0) + 1
      save()
    }

    async function resolveAuto(r, signal) {
      if (r.model !== "auto") return r.model
      if (autoModels[r.host]) return autoModels[r.host]
      var text = ""
      var res = await net({ method: "GET", url: catalog.hosts[r.host].baseURL + "/models", headers: {}, onChunk: function (c) { text += c }, signal: signal })
      if (res.status !== 200) throw HostError(res.status, "no local model list")
      var list = (JSON.parse(text).data || []).map(function (m) { return m.id }).filter(function (m) { return !/embed/i.test(m) })
      if (!list.length) throw HostError(404, "no local model installed")
      return (autoModels[r.host] = list[0])
    }

    /** One streamed chat completion against one host. */
    async function callHost(r, req, on) {
      var h = catalog.hosts[r.host]
      var model = await resolveAuto(r, req.signal)
      var body = { model: model, messages: req.messages, stream: true }
      if (req.tools && req.tools.length) body.tools = req.tools
      if (req.temperature !== undefined) body.temperature = req.temperature
      applyEffort(body, h.effort, req.effort)
      var headers = { "content-type": "application/json", accept: "text/event-stream" }
      var key = keyFor(r.id)
      if (key) headers.authorization = "Bearer " + key
      else if (!h.anonymous && !h.keyless) throw HostError(401, "no key")

      var started = now()
      var firstByte = 0
      var buf = ""
      var raw = ""
      var status = 0
      var result = { content: "", reasoning: "", toolCalls: [], finish: "", host: r.host, hostName: h.name, model: model }
      var sawDelta = false
      var streamError = null

      function line(l) {
        if (l.indexOf("data:") !== 0) return
        var data = l.slice(5).trim()
        if (!data || data === "[DONE]") return
        var j
        try {
          j = JSON.parse(data)
        } catch (e) {
          return
        }
        if (j.error) {
          streamError = HostError(j.error.code || j.error.status || 500, j.error.message || JSON.stringify(j.error))
          return
        }
        var c = (j.choices || [])[0]
        if (!c) return
        var d = c.delta || c.message || {}
        var think = d.reasoning_content || d.reasoning
        if (typeof think === "string" && think) {
          result.reasoning += think
          on.reasoning && on.reasoning(think)
        }
        if (typeof d.content === "string" && d.content) {
          if (!sawDelta) on.start && on.start(result)
          sawDelta = true
          result.content += d.content
          on.delta && on.delta(d.content)
        }
        if (d.tool_calls) {
          for (var i = 0; i < d.tool_calls.length; i++) {
            var tc = d.tool_calls[i]
            var idx = tc.index === undefined ? i : tc.index
            var slot = (result.toolCalls[idx] = result.toolCalls[idx] || { id: "", type: "function", function: { name: "", arguments: "" } })
            if (tc.id) slot.id = tc.id
            if (tc.function && tc.function.name) slot.function.name += tc.function.name
            if (tc.function && tc.function.arguments) slot.function.arguments += tc.function.arguments
          }
          if (!sawDelta) on.start && on.start(result)
          sawDelta = true
        }
        if (c.finish_reason) result.finish = c.finish_reason
      }

      var res = await net({
        method: "POST",
        url: h.baseURL + "/chat/completions",
        headers: headers,
        body: JSON.stringify(body),
        signal: req.signal,
        onChunk: function (chunk) {
          if (!firstByte) firstByte = now()
          if (status !== 200) {
            raw += chunk
            return
          }
          buf += chunk
          var nl
          while ((nl = buf.indexOf("\n")) >= 0) {
            line(buf.slice(0, nl).replace(/\r$/, ""))
            buf = buf.slice(nl + 1)
          }
        },
        onHead: function (s) {
          status = s
        },
      })
      status = res.status
      if (buf) line(buf.replace(/\r$/, ""))
      var q = readQuota(res.headers || {}, res.status, now())
      if (res.status !== 200) {
        var msg = raw.slice(0, 300)
        try {
          var ej = JSON.parse(raw)
          msg = (ej.error && (ej.error.message || ej.error)) || ej.message || msg
        } catch (e) {}
        var err = HostError(res.status, typeof msg === "string" ? msg : JSON.stringify(msg))
        err.waitMs = q.waitMs
        throw err
      }
      if (streamError) throw streamError
      if (q.waitMs !== undefined) benchFor(r, q.waitMs) // answered, but says it's out now
      if (!result.content && !result.toolCalls.length) throw HostError(502, "empty answer")
      var ms = (firstByte || now()) - started
      var k = r.id + "|" + r.model
      speed[k] = speed[k] === undefined ? ms : Math.round(speed[k] * 0.7 + ms * 0.3)
      result.toolCalls = result.toolCalls.filter(Boolean)
      result.ms = now() - started
      save()
      return result
    }

    function cacheKey(model, req) {
      var s = settings()
      if (!cache || s.cache === false) return null
      var routeStr = route(model).map(function (r) { return r.id + ":" + r.model }).join(",")
      return hash(JSON.stringify([model, routeStr, req.messages, req.tools || null, req.effort || null, req.temperature === undefined ? null : req.temperature]))
    }

    /**
     * Ask a model. req: {model, messages, tools?, effort?, temperature?, signal?}
     * on: {delta(text), reasoning(text), start(info), reset(info), tried(info)}
     * Resolves to {content, reasoning, toolCalls, host, hostName, model, ms, cached, tried}
     */
    async function chat(req, on) {
      on = on || {}
      var model = req.model || "pool/auto"
      var ck = cacheKey(model, req)
      if (ck) {
        try {
          var saved = cache.get(ck)
          if (saved) {
            var s = JSON.parse(saved)
            if (s.t + DAY > now()) {
              on.start && on.start(s.v)
              on.delta && on.delta(s.v.content)
              return Object.assign({}, s.v, { cached: true, ms: 0, tried: [] })
            }
          }
        } catch (e) {}
      }
      var list = order(model)
      if (!list.length) {
        var e = new Error("No host for " + model + " can be used yet. Add a free key under Accounts, or turn on Local models.")
        e.setup = true
        throw e
      }
      var tried = []
      for (var i = 0; i < list.length; i++) {
        var r = list[i]
        if (req.signal && req.signal.aborted) throw new Error("Stopped")
        count(r, "requests")
        var began = false
        try {
          var out = await callHost(r, req, {
            delta: on.delta,
            reasoning: on.reasoning,
            start: function (info) {
              began = true
              on.start && on.start(info)
            },
          })
          count(r, "ok")
          tried.push({ host: r.host, model: r.model, ok: true })
          out.tried = tried
          out.cached = false
          if (ck && out.finish !== "length" && !out.toolCalls.length && out.content) {
            try {
              cache.set(ck, JSON.stringify({ t: now(), v: { content: out.content, reasoning: out.reasoning, toolCalls: [], host: out.host, hostName: out.hostName, model: out.model } }))
            } catch (x) {}
          }
          return out
        } catch (err) {
          if (req.signal && req.signal.aborted) throw new Error("Stopped")
          var st = err.status
          var wait = err.waitMs
          if (wait === undefined)
            wait =
              st === 401 || st === 403 || st === 404
                ? 15 * 60000
                : st === 400 || st === 422
                  ? req.tools && req.tools.length
                    ? 5 * 60000 // this host's model won't take tools: skip it for agent work a while
                    : 30000
                  : settings().cooldownMs || 60000
          benchFor(r, wait)
          count(r, st === 429 ? "limited" : "errors")
          tried.push({ host: r.host, model: r.model, ok: false, status: st, error: String(err.message || err).slice(0, 160) })
          on.tried && on.tried(tried[tried.length - 1])
          if (began) on.reset && on.reset({ host: r.host })
          if (st && !RETRYABLE[st] && st !== 401 && st !== 402 && st !== 403 && st !== 404 && st !== 400 && st !== 422) {
            // a request the next host would also refuse: stop here
            if (st >= 400 && st < 500) break
          }
        }
      }
      var fail = new Error("Every host for " + model + " is out or failed right now (" + tried.length + " tried).")
      fail.tried = tried
      throw fail
    }

    function status() {
      var t = now()
      var models = [{ id: "pool/auto", name: "Auto: best model that answers now" }]
      for (var id in catalog.pools) if (id !== "auto") models.push({ id: "pool/" + id, name: catalog.pools[id].name })
      return models.map(function (m) {
        var rs = route(m.id)
        var ready = rs.filter(function (r) { return usable(r.id) })
        var resting = ready.filter(function (r) { return bench[r.id + "|" + r.model] > t })
        return { id: m.id, name: m.name, hosts: rs.length, ready: ready.length, resting: resting.length }
      })
    }

    return {
      chat: chat,
      order: order,
      route: route,
      status: status,
      usage: function () { return usage },
      bench: function () { return bench },
      speed: function () { return speed },
      flush: flush,
      keyFor: keyFor,
      usable: usable,
    }
  }

  var api = { createPool: createPool, readQuota: readQuota, parseDuration: parseDuration, hash: hash, applyEffort: applyEffort }
  root.MetsPool = api
  if (typeof module !== "undefined" && module.exports) module.exports = api
})(typeof window !== "undefined" ? window : globalThis)
