#!/usr/bin/env bash
# Netlify ignore command for the marketplace site (see netlify.toml).
# Runs from the repo root. Exit 0 = nothing relevant changed, skip the build;
# exit 1 (or any error) = build.

# First build of a branch or preview, or nothing to compare against: build.
# Also every redeploy of the same commit: "Clear cache and deploy site" runs
# with CACHED_COMMIT_REF equal to COMMIT_REF (Netlify's docs), and a deploy
# that only changes the key's variables (a rotation, docs/platform/
# neon-move-plan.md §8b.7) has no git change, so it must never be skipped.
if [ -z "$CACHED_COMMIT_REF" ] || [ "$CACHED_COMMIT_REF" = "$COMMIT_REF" ]; then
  exit 1
fi

# A build hook's build: Netlify never cancels one whatever this answers; say
# so here too, should that ever change. The rotation runbook deploys through
# the build hook or "Clear cache and deploy site", never a plain redeploy,
# which can be skipped when the commit it builds changed nothing here.
if [ -n "$INCOMING_HOOK_URL" ] || [ -n "$INCOMING_HOOK_TITLE" ] || [ -n "$INCOMING_HOOK_BODY" ]; then
  exit 1
fi

# supabase/ is left out on purpose: migrations don't change the marketplace
# build, and marketplace code that needs a schema change also touches
# apps/marketplace or packages/db (generated types).
git diff --quiet "$CACHED_COMMIT_REF" "$COMMIT_REF" -- \
  apps/marketplace \
  packages \
  package.json \
  package-lock.json
