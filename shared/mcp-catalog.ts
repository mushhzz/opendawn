/** Public MCP endpoints and their published OAuth trust boundaries.
 * Discover paths at sign-in. Never accept a different issuer origin from a
 * custom endpoint or send a secret to an arbitrary metadata-supplied host. */
export interface HostedMcp {
  id: string
  name: string
  description: string
  url: string
  doc: string
  scope?: string
  issuer?: string
  resource?: string
  browserOrigin?: string
  clientOrigin?: string
}
export const hostedMcp: HostedMcp[] = [
  {
    id: 'airtable',
    name: 'Airtable',
    description: 'Bases, tables and records',
    url: 'https://mcp.airtable.com/mcp',
    doc: 'https://support.airtable.com/docs/using-the-airtable-mcp-server',
    scope: 'data.records:read schema.bases:read workspacesAndBases:read',
    issuer: 'https://airtable.com/oauth2/v1',
    resource: 'https://mcp.airtable.com',
  },
  {
    id: 'amplitude',
    name: 'Amplitude',
    description: 'Product metrics and user journeys',
    url: 'https://mcp.amplitude.com/mcp',
    doc: 'https://amplitude.com/docs/amplitude-ai/amplitude-mcp',
    scope: 'all:read',
  },
  {
    id: 'atlassian',
    name: 'Atlassian',
    description: 'Jira issues and Confluence pages',
    url: 'https://mcp.atlassian.com/v2/mcp',
    doc: 'https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/',
    scope:
      'read:me offline_access read:jira:agent-interface search:jira:agent-interface read:confluence:agent-interface search:confluence:agent-interface',
    issuer: 'https://auth.atlassian.com/VCeDsk8ZHncYF1g234fKtc4lNipbBhu3',
  },
  {
    id: 'clickup',
    name: 'ClickUp',
    description: 'Workspaces, lists and tasks',
    url: 'https://mcp.clickup.com/mcp',
    doc: 'https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server',
    scope: 'read',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    description: 'Accounts and developer services',
    url: 'https://mcp.cloudflare.com/mcp',
    doc: 'https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/',
    scope: 'user:read account:read',
  },
  {
    id: 'figma',
    name: 'Figma',
    description: 'Design files and components',
    url: 'https://mcp.figma.com/mcp',
    doc: 'https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/',
    scope: 'mcp:connect',
    issuer: 'https://api.figma.com',
    browserOrigin: 'https://www.figma.com',
  },
  {
    id: 'granola',
    name: 'Granola',
    description: 'Meeting notes and transcripts',
    url: 'https://mcp.granola.ai/mcp',
    doc: 'https://docs.granola.ai/help-center/sharing/integrations/mcp',
    scope: 'mcp',
    issuer: 'https://mcp-auth.granola.ai',
  },
  {
    id: 'intercom',
    name: 'Intercom',
    description: 'Customer conversations and support',
    url: 'https://mcp.intercom.com/mcp',
    doc: 'https://developers.intercom.com/docs/guides/mcp',
    scope: 'mcp',
  },
  {
    id: 'linear',
    name: 'Linear',
    description: 'Projects, teams, issues and bug tickets',
    url: 'https://mcp.linear.app/mcp',
    doc: 'https://linear.app/docs/mcp',
    scope: 'read',
  },
  {
    id: 'mixpanel',
    name: 'Mixpanel',
    description: 'Events, insights and funnels',
    url: 'https://mcp.mixpanel.com/mcp',
    doc: 'https://docs.mixpanel.com/docs/features/mcp',
    scope: 'projects analysis events insights data:read funnels',
    issuer: 'https://auth.mixpanel.com',
    browserOrigin: 'https://mixpanel.com',
    clientOrigin: 'https://mixpanel.com',
  },
  {
    id: 'notion',
    name: 'Notion',
    description: 'Pages, databases and workspace search',
    url: 'https://mcp.notion.com/mcp',
    doc: 'https://developers.notion.com/guides/mcp/get-started-with-mcp',
    scope: 'default',
  },
  {
    id: 'posthog',
    name: 'PostHog',
    description: 'Product analytics and feature flags',
    url: 'https://mcp.posthog.com/mcp',
    doc: 'https://posthog.com/docs/model-context-protocol',
    issuer: 'https://oauth.posthog.com',
  },
  {
    id: 'resend',
    name: 'Resend',
    description: 'Email delivery and sending',
    url: 'https://mcp.resend.com/mcp',
    doc: 'https://resend.com/docs/knowledge-base/mcp-server',
    scope: 'emails:send',
    issuer: 'https://api.resend.com',
    resource: 'https://mcp.resend.com',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    description: 'Organizations and dashboards',
    url: 'https://mcp.sentry.dev/mcp',
    doc: 'https://docs.sentry.io/product/sentry-mcp/',
    scope: 'org:read dashboard:read saved_query:read',
  },
  {
    id: 'square',
    name: 'Square',
    description: 'Commerce and payments',
    url: 'https://mcp.squareup.com/mcp',
    doc: 'https://developer.squareup.com/docs/mcp',
  },
  {
    id: 'stripe',
    name: 'Stripe',
    description: 'Customers, billing and payments',
    url: 'https://mcp.stripe.com',
    doc: 'https://docs.stripe.com/mcp',
    scope: 'mcp',
    issuer: 'https://access.stripe.com/mcp',
  },
  {
    id: 'supabase',
    name: 'Supabase',
    description: 'Projects, database and analytics',
    url: 'https://mcp.supabase.com/mcp',
    doc: 'https://supabase.com/docs/guides/getting-started/mcp',
    scope: 'organizations:read projects:read database:read analytics:read',
    issuer: 'https://api.supabase.com',
  },
  {
    id: 'todoist',
    name: 'Todoist',
    description: 'Projects and tasks',
    url: 'https://ai.todoist.net/mcp',
    doc: 'https://github.com/Doist/todoist-ai',
    scope: 'data:read_write',
    issuer: 'https://todoist.com',
  },
  {
    id: 'vercel',
    name: 'Vercel',
    description: 'Projects and deployments',
    url: 'https://mcp.vercel.com',
    doc: 'https://vercel.com/docs/mcp/vercel-mcp',
    scope: 'openid',
    issuer: 'https://vercel.com',
    clientOrigin: 'https://api.vercel.com',
  },
  {
    id: 'webflow',
    name: 'Webflow',
    description: 'Sites, design and CMS collections',
    url: 'https://mcp.webflow.com/mcp',
    doc: 'https://developers.webflow.com/mcp/reference/getting-started',
  },
]
export function hostedServer(url: URL) {
  return hostedMcp.find((entry) => new URL(entry.url).href === url.href)
}
