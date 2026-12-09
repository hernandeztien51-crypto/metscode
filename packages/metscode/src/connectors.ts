// One-command MCP connectors. Local ones run on your machine through npx/uvx;
// remote ones sign in with the service's own OAuth (`metscode mcp auth <id>`) or your token.
type Server = Record<string, unknown>
export interface Connector {
  id: string
  name: string
  kind: "local" | "remote"
  auth?: string
  server: (args: string[]) => Server
}
const local = (command: string[], env?: Record<string, string>) => (args: string[]) => ({ type: "local", command: [...command, ...args], ...(env ? { environment: env } : {}) })
const remote = (url: string) => () => ({ type: "remote", url })

export const CONNECTORS: Connector[] = [
  { id: "filesystem", name: "Files in a folder you choose", kind: "local", server: (a) => local(["npx", "-y", "@modelcontextprotocol/server-filesystem"])(a.length ? a : [process.cwd()]) },
  { id: "memory", name: "Knowledge-graph memory", kind: "local", server: local(["npx", "-y", "@modelcontextprotocol/server-memory"]) },
  { id: "sequential-thinking", name: "Step-by-step thinking", kind: "local", server: local(["npx", "-y", "@modelcontextprotocol/server-sequential-thinking"]) },
  { id: "fetch", name: "Fetch web pages", kind: "local", server: local(["uvx", "mcp-server-fetch"]) },
  { id: "git", name: "Git repository tools", kind: "local", server: local(["uvx", "mcp-server-git"]) },
  { id: "playwright", name: "Browser automation (Playwright)", kind: "local", server: local(["npx", "-y", "@playwright/mcp@latest"]) },
  { id: "github", name: "GitHub", kind: "remote", auth: "Sign in with: metscode mcp auth github", server: remote("https://api.githubcopilot.com/mcp/") },
  { id: "context7", name: "Context7 library docs", kind: "remote", server: remote("https://mcp.context7.com/mcp") },
  { id: "deepwiki", name: "DeepWiki repo docs", kind: "remote", server: remote("https://mcp.deepwiki.com/mcp") },
  { id: "cloudflare-docs", name: "Cloudflare docs", kind: "remote", server: remote("https://docs.mcp.cloudflare.com/mcp") },
  { id: "cloudflare", name: "Cloudflare account (Workers, AI Gateway…)", kind: "remote", auth: "Sign in with: metscode mcp auth cloudflare", server: remote("https://mcp.cloudflare.com/mcp") },
  { id: "huggingface", name: "Hugging Face Hub", kind: "remote", auth: "Sign in with: metscode mcp auth huggingface", server: remote("https://huggingface.co/mcp") },
  { id: "sentry", name: "Sentry", kind: "remote", auth: "Sign in with: metscode mcp auth sentry", server: remote("https://mcp.sentry.dev/mcp") },
  { id: "linear", name: "Linear", kind: "remote", auth: "Sign in with: metscode mcp auth linear", server: remote("https://mcp.linear.app/mcp") },
  { id: "notion", name: "Notion", kind: "remote", auth: "Sign in with: metscode mcp auth notion", server: remote("https://mcp.notion.com/mcp") },
  { id: "supabase", name: "Supabase", kind: "remote", auth: "Sign in with: metscode mcp auth supabase", server: remote("https://mcp.supabase.com/mcp") },
  { id: "vercel", name: "Vercel", kind: "remote", auth: "Sign in with: metscode mcp auth vercel", server: remote("https://mcp.vercel.com") },
  { id: "stripe", name: "Stripe", kind: "remote", auth: "Sign in with: metscode mcp auth stripe", server: remote("https://mcp.stripe.com") },
  { id: "exa", name: "Exa web search", kind: "remote", server: remote("https://mcp.exa.ai/mcp") },
]
