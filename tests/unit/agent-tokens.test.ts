import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AGENT_TOKEN_PREFIX,
  agentTokenDisplayPrefix,
  extractBearerToken,
  generateAgentToken,
  hashAgentToken,
  hasScope,
  isAgentTokenFormat,
} from '../../src/lib/agent-tokens.ts'

test('generateAgentToken gera token com prefixo e formato valido', () => {
  const token = generateAgentToken()
  assert.ok(token.startsWith(AGENT_TOKEN_PREFIX))
  assert.ok(isAgentTokenFormat(token))
  assert.notEqual(generateAgentToken(), token)
})

test('isAgentTokenFormat rejeita formatos invalidos', () => {
  assert.equal(isAgentTokenFormat(''), false)
  assert.equal(isAgentTokenFormat('flw_agent_curto'), false)
  assert.equal(isAgentTokenFormat('outro_' + 'a'.repeat(43)), false)
  assert.equal(isAgentTokenFormat(AGENT_TOKEN_PREFIX + 'a'.repeat(31)), false)
  assert.equal(isAgentTokenFormat(AGENT_TOKEN_PREFIX + 'a'.repeat(32) + '!'), false)
})

test('hashAgentToken e deterministico e nao expoe o token', () => {
  const token = generateAgentToken()
  const hash = hashAgentToken(token)
  assert.equal(hash, hashAgentToken(token))
  assert.match(hash, /^[0-9a-f]{64}$/)
  assert.ok(!hash.includes(token))
})

test('agentTokenDisplayPrefix mostra so o comeco', () => {
  const token = generateAgentToken()
  const prefix = agentTokenDisplayPrefix(token)
  assert.ok(token.startsWith(prefix))
  assert.ok(prefix.length < token.length)
})

test('extractBearerToken extrai apenas Bearer com formato de agente', () => {
  const token = generateAgentToken()
  assert.equal(extractBearerToken(`Bearer ${token}`), token)
  assert.equal(extractBearerToken(`bearer ${token}`), token)
  assert.equal(extractBearerToken(token), null)
  assert.equal(extractBearerToken('Bearer qualquer-coisa'), null)
  assert.equal(extractBearerToken(null), null)
})

test('hasScope respeita os escopos do token', () => {
  const auth = { userId: 'u1', tokenId: 't1', scopes: ['pix:create'] }
  assert.equal(hasScope(auth, 'pix:create'), true)
  assert.equal(hasScope(auth, 'pix:read'), false)
})
