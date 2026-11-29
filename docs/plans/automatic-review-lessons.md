# Automatic review lessons

Status: proposed

## Goal

Optionally learn reusable review lessons from completed GitLab merge requests. This is deferred work, not part of the polling-only Pi Durable replacement.

Pi Durable's persisted conversations support execution recovery; they are not automatically curated review lessons.

## Scope

- Discover closure or merge of MRs reviewed and published by this deployment through reconciliation, without webhooks.
- Evaluate the terminal change, relevant discussion, and the associated review to decide whether they support a reusable lesson. Producing no lesson is a valid outcome.
- Make accepted lessons available as untrusted advisory context for subsequent reviews. Neither a merged MR nor a model-generated lesson establishes project policy.
- Build on Pi Durable's public APIs without modifying its internals or bundled tools.

Do not import legacy Wormtamer databases, comments, reviews, or memories. Do not add an HTTP listener, sharing controls, or a separate job engine for this feature.

## Decisions deferred to this task

Define the lesson prompt, evidence selection, storage and retrieval rules, and handling of later corrections when this feature is approved. Do not change the upstream review rubric merely to accommodate lesson extraction.

## Verification

Reconciliation discovers eligible terminal MRs despite restarts. Repeated scans and interrupted evaluation do not create duplicate lessons. Unsupported evidence produces no lesson, and retrieved lessons remain advisory rather than instructions overriding the review policy.
