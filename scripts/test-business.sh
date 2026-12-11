#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
exec node --import ./tests/helpers/mini-module-resolver.ts --test "tests/**/!(postgres-*|shared-demo-bootstrap).test.{js,ts}"
