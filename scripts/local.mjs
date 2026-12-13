import { writeFileSync } from 'node:fs'
import { generate } from '../cli/crypto.mjs'

// Create a separate local identity once. Never replace an existing storage key.
try {
  writeFileSync('.dev.vars', `ADMIN_TOKEN=${generate()}\nSTORAGE_KEY=${generate()}\n`, {
    flag: 'wx',
    mode: 0o600,
  })
} catch (error) {
  if (error.code !== 'EEXIST') throw error
}
console.log('Use ADMIN_TOKEN from .dev.vars to open your local Holobus. Keep this file private.')
