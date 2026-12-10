#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
exec node --test "tests/**/!(postgres-*|shared-demo-bootstrap).test.{js,ts}"
