import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { materializeTakeoverBundle } from '../src/takeover-materialize.mjs'

test('materializes skill references, scripts and token into workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-takeover-'))
  try {
    const json = { bundle: {
      workspace: { cwd_hint: root },
      env: { GRAPE_SESSION_TOKEN: 'tko_test' },
      assets: {
        skill: { name: 'qa-cli', mode: 'inline', files: {
          'SKILL.md': '# qa',
          'references/cli.md': '# cli',
        } },
        scripts: [{ filename: 'report.sh', content: '#!/bin/sh\necho ok\n' }],
      },
    } }
    const out = materializeTakeoverBundle(json, { cwd: root })
    assert.equal(readFileSync(join(root, '.grape-takeover-skills/qa-cli/references/cli.md'), 'utf8'), '# cli')
    assert.equal(readFileSync(join(root, '.grape-takeover/report.sh'), 'utf8'), '#!/bin/sh\necho ok\n')
    assert.equal(readFileSync(join(root, '.grape-takeover-token'), 'utf8'), 'tko_test\n')
    assert.equal(statSync(join(root, '.grape-takeover-token')).mode & 0o777, 0o600)
    assert.ok(out.skill_files.length >= 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('rejects path traversal in skill files', () => {
  const root = mkdtempSync(join(tmpdir(), 'grape-takeover-'))
  try {
    const out = materializeTakeoverBundle({ bundle: { workspace: { cwd_hint: root }, assets: {
      skill: { name: 'x', files: { '../evil.md': 'no' } },
    } } }, { cwd: root })
    assert.equal(out.skill_files.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})