// Metscode agent for the Android app: the model reads, writes and edits files in the app's own
// workspace folder and can run shell commands there, each one only after you tap Allow
// (unless you switch on "Run commands without asking" in Settings).
;(function (root) {
  "use strict"

  var TOOLS = [
    { type: "function", function: { name: "list_files", description: "List files and folders under a path in the workspace ('.' for the top).", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } },
    { type: "function", function: { name: "read_file", description: "Read a text file from the workspace.", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } },
    { type: "function", function: { name: "write_file", description: "Create or replace a text file in the workspace.", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } } },
    { type: "function", function: { name: "edit_file", description: "Replace one exact piece of text in a workspace file with new text.", parameters: { type: "object", properties: { path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" } }, required: ["path", "old_text", "new_text"] } } },
    { type: "function", function: { name: "run_command", description: "Run a shell command (Android's sh and toybox: ls, cat, grep, sed, find, sh scripts) in the workspace folder. The user approves each command.", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } },
  ]

  var SYSTEM =
    "You are Metscode, a coding agent running inside an Android app. You work in one workspace folder on the phone " +
    "through tools: list_files, read_file, write_file, edit_file and run_command. The shell is Android's /system/bin/sh with toybox " +
    "(no node, python or package manager unless the user installed them). Paths are relative to the workspace. " +
    "Make the change, check it, then say briefly what you did."

  function args(tc) {
    try {
      return JSON.parse(tc.function.arguments || "{}")
    } catch (e) {
      return {}
    }
  }

  async function runTool(tc, fs, ui, settings) {
    var a = args(tc)
    var name = tc.function.name
    try {
      if (name === "list_files") return fs.list(a.path || ".")
      if (name === "read_file") return fs.read(a.path)
      if (name === "write_file") {
        fs.write(a.path, a.content || "")
        return "wrote " + a.path + " (" + (a.content || "").length + " chars)"
      }
      if (name === "edit_file") {
        var text = fs.read(a.path)
        var at = text.indexOf(a.old_text)
        if (at < 0) return "error: old_text not found in " + a.path
        if (text.indexOf(a.old_text, at + 1) >= 0) return "error: old_text appears more than once in " + a.path + "; include more of the text around it"
        fs.write(a.path, text.slice(0, at) + a.new_text + text.slice(at + a.old_text.length))
        return "edited " + a.path
      }
      if (name === "run_command") {
        var ok = settings.autoRun ? true : await ui.approve(a.command)
        if (!ok) return "The user declined to run this command."
        var r = await fs.run(a.command)
        return "exit " + r.code + "\n" + String(r.out).slice(-6000)
      }
      return "error: unknown tool " + name
    } catch (e) {
      return "error: " + (e.message || e)
    }
  }

  /**
   * Run one agent turn. history: chat messages so far (user/assistant/tool), mutated in place.
   * ui: {delta(text), start(info), reset(), tool(name, args, result), approve(command) -> Promise<bool>}
   */
  async function runAgent(pool, fs, history, opts, ui) {
    var settings = opts.settings || {}
    var steps = opts.maxSteps || 16
    var last = null
    for (var s = 0; s < steps; s++) {
      var res = await pool.chat(
        { model: opts.model, effort: opts.effort, tools: TOOLS, signal: opts.signal, messages: [{ role: "system", content: SYSTEM }].concat(history) },
        { delta: ui.delta, start: ui.start, reset: ui.reset, reasoning: ui.reasoning, tried: ui.tried },
      )
      last = res
      var msg = { role: "assistant", content: res.content || "" }
      if (res.toolCalls.length) msg.tool_calls = res.toolCalls.map(function (tc, i) { return { id: tc.id || "call_" + s + "_" + i, type: "function", function: tc.function } })
      history.push(msg)
      if (!res.toolCalls.length) return res
      for (var i = 0; i < msg.tool_calls.length; i++) {
        var tc = msg.tool_calls[i]
        var out = await runTool(tc, fs, ui, settings)
        ui.tool && ui.tool(tc.function.name, args(tc), out)
        history.push({ role: "tool", tool_call_id: tc.id, content: String(out).slice(0, 20000) })
      }
      ui.step && ui.step(s + 1)
    }
    return Object.assign({}, last, { content: (last && last.content) || "", stoppedAfter: steps })
  }

  var api = { runAgent: runAgent, TOOLS: TOOLS, runTool: runTool }
  root.MetsAgent = api
  if (typeof module !== "undefined" && module.exports) module.exports = api
})(typeof window !== "undefined" ? window : globalThis)
