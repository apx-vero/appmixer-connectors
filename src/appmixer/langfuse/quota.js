'use strict';

// Langfuse Cloud rate limits (https://langfuse.com/faq/all/api-limits) are per organization and
// resource bucket, in fixed one-minute windows. The rules pace one user's flows at the Core plan's
// limits; Hobby allows less (General API 30 req/min), and every request retries a 429 after its
// Retry-After. Self-hosted instances have no limits.
module.exports = {
    rules: [
        {
            // OpenTelemetry ingestion (Create Trace, Create Observation).
            limit: 1000,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'tracing',
            scope: 'userId'
        },
        {
            // Datasets and dataset items.
            limit: 100,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'datasets',
            scope: 'userId'
        },
        {
            // Reading prompts (Get Prompt): not limited by Langfuse, paced only to protect the instance.
            limit: 1000,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'prompts',
            scope: 'userId'
        },
        {
            // Every other public endpoint: observations, scores, prompt changes, comments, projects.
            limit: 100,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        }
    ]
};
