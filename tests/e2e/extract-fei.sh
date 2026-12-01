#!/bin/sh
# Builds the production FEI image (Rspack runs in Linux) and copies its static files to ./fei-dist for the E2E stack.
set -e
cd "$(dirname "$0")"
docker build -q -t pso-stream-web:e2e ../../frontends/fei-stream
docker rm -f pso-stream-e2e-extract >/dev/null 2>&1 || true
docker create --name pso-stream-e2e-extract pso-stream-web:e2e >/dev/null
rm -rf fei-dist
docker cp pso-stream-e2e-extract:/usr/share/nginx/html ./fei-dist
docker rm pso-stream-e2e-extract >/dev/null
echo "fei-dist ready"
