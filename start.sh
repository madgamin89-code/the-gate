#!/bin/bash
# The Gate — start server (Linux/macOS)
# Usage: ./start.sh

set -e
cd "$(dirname "$0")"

if ! command -v node &> /dev/null; then
  echo "Error: Node.js is not installed. Install from https://nodejs.org"
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "Installing dependencies..."
  npm install
fi

echo ""
echo "  Starting The Gate..."
echo "  http://localhost:3001"
echo ""

node server.js
