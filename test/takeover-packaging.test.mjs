import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { materializeTakeoverPackaging } from '../src/takeover-packaging.mjs'

test('writes takeover scripts and tko token with private mode', () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-packaging-'))
  try {
    const bundle = {
      workspace: { cwd_hint: root },
      env: { GRAPE_SESSION_TOKEN: 'tko_test' },
      assets: { scripts: [{ filename: 'report.sh', content: '#!/bin/sh\necho ok\n' }] },
    }
    const out = materializeTakeoverPackaging(bundle, root)
    assert.equal(readFileSync(join(root, '.grape-takeover/report.sh'), 'utf8'), '#!/bin/sh\necho ok\n')
    assert.equal(readFileSync(join(root, '.grape-takeover-token'), 'utf8'), 'tko_test\n')
    assert.equal(statSync(join(root, '.grape-takeover-token')).mode & 0o777, 0o600)
    assert.equal(out.token_file, join(root, '.grape-takeover-token'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('does not write scripts outside workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-packaging-'))
  try {
    const out = materializeTakeoverPackaging({
      workspace: { cwd_hint: root },
      env: { GRAPE_SESSION_TOKEN: 'x' },
      assets: { scripts: [{ filename: '../escape.sh', content: 'x' }] },
    }, root)
    assert.equal(out.script_files.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})