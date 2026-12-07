'use strict';

const lib = require('../../lib');

// A trace is written as its root span through the OpenTelemetry endpoint
// (POST /api/public/otel/v1/traces, https://langfuse.com/integrations/native/opentelemetry):
// the trace attributes (langfuse.trace.*, langfuse.user.id, …) name the trace, the observation
// attributes carry the run's input and output. The IDs are generated here, so the answer needs
// no read-back.
module.exports = {

    async receive(context) {

        const {
            name, input, output, userId, sessionId, tags, metadata, environment, release, version,
            level, statusMessage, startTime, endTime, traceId: givenTraceId
        } = context.messages.in.content;

        if (!name) {
            throw new context.CancelError('Name is required!');
        }

        const traceId = givenTraceId ? lib.checkTraceId(context, givenTraceId) : lib.newTraceId();
        const spanId = lib.newSpanId();
        const { startMs, endMs } = lib.spanTimes(context, startTime, endTime);
        const metadataObject = lib.parseJsonObject(context, metadata, 'Metadata');

        const attributes = lib.otelAttributes({
            'langfuse.trace.name': name,
            'langfuse.user.id': userId,
            'langfuse.session.id': sessionId,
            'langfuse.trace.tags': lib.toList(tags),
            'langfuse.release': release,
            'langfuse.version': version,
            'langfuse.environment': lib.checkEnvironment(context, environment),
            'langfuse.observation.type': 'span',
            'langfuse.observation.input': input === undefined || input === '' ? undefined : lib.ioText(input),
            'langfuse.observation.output': output === undefined || output === '' ? undefined : lib.ioText(output),
            'langfuse.observation.level': level || undefined,
            'langfuse.observation.status_message': statusMessage
        }, [
            // Trace metadata is filterable on the trace; the root observation carries the same keys.
            { prefix: 'langfuse.trace.metadata', object: metadataObject },
            { prefix: 'langfuse.observation.metadata', object: metadataObject }
        ]);

        await lib.exportSpans(context, [lib.buildSpan({
            traceId,
            spanId,
            name,
            startMs,
            endMs,
            attributes,
            level,
            statusMessage
        })]);

        const result = {
            traceId,
            observationId: spanId,
            name,
            startTime: new Date(startMs).toISOString(),
            endTime: new Date(endMs).toISOString()
        };
        const url = await lib.traceLink(context, traceId);
        if (url) {
            result.traceUrl = url;
        }
        return context.sendJson(result, 'out');
    }
};
