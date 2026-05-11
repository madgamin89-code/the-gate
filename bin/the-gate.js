#!/usr/bin/env node
'use strict'

const { execSync } = require('child_process')
const path = require('path')
const os = require('os')

const root = path.join(__dirname, '..')

// Start server
require(path.join(root, 'server.js'))

// Open browser after short delay
setTimeout(() => {
  const url = 'http://localhost:3001'
  try {
    const cmd = process.platform === 'win32' ? `start ${url}`
              : process.platform === 'darwin' ? `open ${url}`
              : `xdg-open ${url}`
    execSync(cmd, { stdio: 'ignore' })
  } catch {}
}, 1500)
