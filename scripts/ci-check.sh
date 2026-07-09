#!/bin/bash
set -e

echo "=== Running CI Checks ==="

echo "1. Checking formatting..."
npm run format:check

echo "2. Running linter..."
npm run lint

echo "3. Running build..."
npm run build

echo "4. Running tests..."
npm test

echo "=== All CI checks passed successfully! ==="
