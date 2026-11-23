#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
exec node --test tests/*.test.js tests/e2e/*.test.js
