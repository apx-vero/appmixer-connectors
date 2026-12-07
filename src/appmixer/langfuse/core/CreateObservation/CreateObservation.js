'use strict';

const lib = require('../../lib');

// One observation written as an OpenTelemetry span (POST /api/public/otel/v1/traces) with the
// Langfuse attribute mapping (https://langfuse.com/integrations/native/opentelemetry):
// langfuse.observation.type selects generation, span, event, agent, tool …, and the generation
// attributes (model, usage_details, cost_details, prompt) are set only when given.
const MODEL_TYPES = ['generation', 'embedding'];

module.exports = {

    async receive(context) {

        const {
            traceId: givenTraceId, parentObservationId, type, name, input, output, model, modelParameters,
            inputTokens, outputTokens, totalCost, promptName, promptVersion, completionStartTime, metadata,
            level, statusMessage, environment, version, startTime, endTime
        } = context.messages.in.content;

        if (!name) {
            throw new context.CancelError('Name is required!');
        }
        if (parentObservationId && !givenTraceId) {
            throw new context.CancelError('Parent Observation ID requires Trace ID.');
        }

        const observationType = type || 'generation';
        const traceId = givenTraceId ? lib.checkTraceId(context, givenTraceId) : lib.newTraceId();
        const parentSpanId = parentObservationId
            ? lib.checkSpanId(context, parentObservationId, 'Parent Observation ID')
            : undefined;
        const spanId = lib.newSpanId();
        let { startMs, endMs } = lib.spanTimes(context, startTime, endTime);
        if (observationType === 'event') {
            // An event is a point in time.
            startMs = endMs;
        }

        const inTokens = lib.toNumber(context, inputTokens, 'Input Tokens', { integer: true, min: 0 });
        const outTokens = lib.toNumber(context, outputTokens, 'Output Tokens', { integer: true, min: 0 });
        const usage = lib.compact({
            input: inTokens,
            output: outTokens,
            total: inTokens !== undefined && outTokens !== undefined ? inTokens + outTokens : undefined
        });
        const cost = lib.toNumber(context, totalCost, 'Total Cost', { min: 0 });
        const parameters = lib.parseJsonObject(context, modelParameters, 'Model Parameters');
        const promptVersionNumber = lib.toNumber(context, promptVersion, 'Prompt Version', { integer: true, min: 1 });
        if (promptVersionNumber !== undefined && !promptName) {
            throw new context.CancelError('Prompt Version requires Prompt Name.');
        }
        const withModel = MODEL_TYPES.includes(observationType);

        const attributes = lib.otelAttributes({
            'langfuse.observation.type': observationType,
            'langfuse.observation.input': input === undefined || input === '' ? undefined : lib.ioText(input),
            'langfuse.observation.output': output === undefined || output === '' ? undefined : lib.ioText(output),
            'langfuse.observation.level': level || undefined,
            'langfuse.observation.status_message': statusMessage,
            'langfuse.observation.model.name': withModel ? model : undefined,
            'langfuse.observation.model.parameters': withModel && parameters ? JSON.stringify(parameters) : undefined,
            'langfuse.observation.usage_details': withModel && Object.keys(usage).length ? JSON.stringify(usage) : undefined,
            'langfuse.observation.cost_details': withModel && cost !== undefined ? JSON.stringify({ total: cost }) : undefined,
            'langfuse.observation.prompt.name': withModel ? promptName : undefined,
            'langfuse.observation.prompt.version': withModel ? promptVersionNumber : undefined,
            'langfuse.observation.completion_start_time': withModel
                ? lib.toIso(context, completionStartTime, 'Completion Start Time')
                : undefined,
            'langfuse.environment': lib.checkEnvironment(context, environment),
            'langfuse.version': version
        }, [{ prefix: 'langfuse.observation.metadata', object: lib.parseJsonObject(context, metadata, 'Metadata') }]);

        await lib.exportSpans(context, [lib.buildSpan({
            traceId,
            spanId,
            parentSpanId,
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
            type: observationType,
            name,
            startTime: new Date(startMs).toISOString(),
            endTime: new Date(endMs).toISOString()
        };
        if (parentSpanId) {
            result.parentObservationId = parentSpanId;
        }
        const url = await lib.traceLink(context, traceId);
        if (url) {
            result.traceUrl = url;
        }
        return context.sendJson(result, 'out');
    }
};
