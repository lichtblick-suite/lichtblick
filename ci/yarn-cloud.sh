#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Run the project's pinned Yarn in a cloud workspace with a read-only home.
set -eu

root="$(cd "$(dirname "$0")/.." && pwd)"
export COREPACK_HOME="${COREPACK_HOME:-$root/.yarn/corepack}"
export YARN_GLOBAL_FOLDER="${YARN_GLOBAL_FOLDER:-$root/.yarn/global}"

# Corepack downloads Yarn before Yarn reads its own registry and proxy settings.
export COREPACK_NPM_REGISTRY="${COREPACK_NPM_REGISTRY:-https://registry.npmjs.org}"
export YARN_NPM_REGISTRY_SERVER="${YARN_NPM_REGISTRY_SERVER:-$COREPACK_NPM_REGISTRY}"
export NODE_USE_ENV_PROXY="${NODE_USE_ENV_PROXY:-1}"
if [[ -n "${HTTP_PROXY:-${http_proxy:-}}" ]]; then
  export YARN_HTTP_PROXY="${YARN_HTTP_PROXY:-${HTTP_PROXY:-$http_proxy}}"
fi
if [[ -n "${HTTPS_PROXY:-${https_proxy:-}}" ]]; then
  export YARN_HTTPS_PROXY="${YARN_HTTPS_PROXY:-${HTTPS_PROXY:-$https_proxy}}"
fi

exec corepack yarn "$@"
