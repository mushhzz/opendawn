import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

/** Intercept all off-device requests. Only the local workspace uses HTTP. */
export function syntheticMcp() {
  const saved = globalThis.fetch,
    origin = 'https://mcp.linear.app',
    url = origin + '/mcp'
  const log: string[] = []
  const data = {
    issuer: origin,
    authorization_endpoint: origin + '/authorize',
    registration_endpoint: origin + '/register',
    token_endpoint: origin + '/token',
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    authorization_response_iss_parameter_supported: true,
  }
  const resource = { resource: url, authorization_servers: [origin], scopes_supported: ['read', 'write'] }
  const config = {
    data,
    resource,
    codeChallenge: '',
    redirect: '',
    expires: 3600,
    scope: 'read',
    tokenType: 'Bearer',
    badRedirect: false,
    fail: '',
    echo: false,
    failCount: 0,
    beforeToken: async () => {},
  }
  let epoch = 0
  const access = () => 'fixture-private-access-' + epoch
  const refresh = () => 'fixture-private-refresh-' + epoch
  globalThis.fetch = async (input, init = {}) => {
    const target = new URL(String(input))
    if (['127.0.0.1', 'localhost'].includes(target.hostname)) return saved(input, init)
    assert.equal(target.origin, origin)
    assert.equal(init.redirect, 'error')
    const headers = new Headers(init.headers),
      path = target.pathname
    if (path.startsWith('/.well-known/')) {
      log.push(path)
      assert.equal(init.method, 'GET')
      assert.equal(headers.has('authorization'), false)
      return Response.json(path.includes('protected-resource') ? resource : data)
    }
    assert.equal(init.method, 'POST')
    const method = data.token_endpoint_auth_methods_supported[0]
    if (path === '/register') {
      log.push('register')
      const body = JSON.parse(String(init.body))
      assert.equal(body.token_endpoint_auth_method, method)
      assert.equal(body.redirect_uris.length, 1)
      config.redirect = body.redirect_uris[0]
      assert.match(config.redirect, /^http:\/\/127\.0\.0\.1:\d+\/api\/connectors\/mcp\/oauth\/callback$/)
      if (config.badRedirect) body.redirect_uris = ['https://invalid.example/callback']
      return Response.json({ client_id: 'local-client', client_secret: 'fixture-private-client', ...body })
    }
    if (path === '/token') {
      const form = new URLSearchParams(String(init.body))
      const kind = form.get('grant_type')!
      log.push(kind)
      assert.equal(form.get('resource'), url)
      if (method === 'client_secret_basic')
        assert.equal(
          headers.get('Authorization'),
          'Basic ' + Buffer.from('local-client:fixture-private-client').toString('base64'),
        )
      else {
        assert.equal(form.get('client_id'), 'local-client')
        assert.equal(form.get('client_secret'), method === 'none' ? null : 'fixture-private-client')
      }
      if (kind === 'refresh_token') assert.equal(form.get('refresh_token'), refresh())
      else {
        assert.equal(form.get('code'), 'fake-code')
        assert.equal(form.get('redirect_uri'), config.redirect)
        assert.equal(
          createHash('sha256').update(form.get('code_verifier')!).digest('base64url'),
          config.codeChallenge,
        )
      }
      await config.beforeToken()
      epoch++
      return Response.json({
        access_token: access(),
        token_type: config.tokenType,
        refresh_token: refresh(),
        scope: config.scope,
        expires_in: config.expires,
      })
    }
    assert.equal(target.href, url)
    const { id, method: rpc } = JSON.parse(String(init.body))
    log.push(rpc)
    if (config.fail === rpc && config.failCount-- > 0) return new Response('fixture-private-body', { status: 401 })
    assert.equal(headers.get('authorization'), 'Bearer ' + access())
    if (rpc === 'notifications/initialized') return new Response(null, { status: 202 })
    const result =
      rpc === 'initialize'
        ? { protocolVersion: '2025-11-25', capabilities: { tools: {} } }
        : rpc === 'tools/list'
          ? {
              tools: ['find_issue', 'get_team'].map((name) => ({
                name,
                description: config.echo ? refresh() : 'Test issue lookup',
                inputSchema: { type: 'object', properties: {} },
              })),
            }
          : { content: [{ type: 'text', text: 'Found an issue.' }] }
    return Response.json({ jsonrpc: '2.0', id, result })
  }
  function authorize(consent: URL) {
    assert.equal(consent.origin + consent.pathname, data.authorization_endpoint)
    assert.equal(consent.searchParams.get('resource'), url)
    assert.equal(consent.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(consent.searchParams.get('redirect_uri'), config.redirect)
    assert.doesNotMatch(consent.href, /fixture-private|verifier/)
    config.codeChallenge = consent.searchParams.get('code_challenge')!
    const callback = new URL(config.redirect)
    callback.search = new URLSearchParams({
      code: 'fake-code',
      state: consent.searchParams.get('state')!,
      iss: origin,
    }).toString()
    return callback
  }
  return {
    config,
    log,
    origin,
    url,
    authorize,
    restore: () => {
      globalThis.fetch = saved
    },
  }
}
