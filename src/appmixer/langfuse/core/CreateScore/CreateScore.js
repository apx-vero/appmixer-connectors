'use strict';

const crypto = require('crypto');
const lib = require('../../lib');

// POST /api/public/scores takes a list of scores and stores them in the background: it answers
// 202 with no ID, or 207 with the rejected count and reasons. The ID is therefore set here (or
// taken from Score ID, which makes a repeated run replace the score instead of adding one).
const BOOLEAN_VALUES = { 'true': 1, '1': 1, 'yes': 1, 'false': 0, '0': 0, 'no': 0 };

const toScoreValue = (context, value, dataType) => {

    if (dataType === 'NUMERIC') {
        const number = Number(value);
        if (typeof value === 'boolean' || String(value).trim() === '' || !Number.isFinite(number)) {
            throw new context.CancelError(`Value must be a number for a Numeric score, got "${value}".`);
        }
        return number;
    }
    if (dataType === 'BOOLEAN') {
        const number = BOOLEAN_VALUES[String(value).trim().toLowerCase()];
        if (number === undefined) {
            throw new context.CancelError(`Value must be true or false (or 1 or 0) for a Boolean score, got "${value}".`);
        }
        return number;
    }
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (dataType === 'TEXT' && (text.length < 1 || text.length > 500)) {
        throw new context.CancelError('Value of a Text score must be 1 to 500 characters long.');
    }
    return text;
};

module.exports = {

    async receive(context) {

        const {
            name, value, dataType, traceId, observationId, sessionId, datasetRunId, comment, configId, metadata,
            environment, scoreId
        } = context.messages.in.content;

        if (!name) {
            throw new context.CancelError('Name is required!');
        }
        if (value === undefined || value === null || value === '') {
            throw new context.CancelError('Value is required!');
        }
        if (!traceId && !sessionId && !datasetRunId) {
            throw new context.CancelError('Set Trace ID, Session ID or Experiment Run ID: the score must belong to one of them.');
        }
        if (observationId && !traceId) {
            throw new context.CancelError('Observation ID requires Trace ID.');
        }

        const type = dataType || 'NUMERIC';
        const scoreValue = toScoreValue(context, value, type);
        const id = scoreId ? String(scoreId).trim() : crypto.randomUUID();

        const score = lib.compact({
            id,
            name,
            value: scoreValue,
            dataType: type,
            traceId: traceId ? String(traceId).trim() : undefined,
            observationId: observationId ? String(observationId).trim() : undefined,
            sessionId,
            datasetRunId,
            comment,
            configId,
            metadata: lib.parseJsonObject(context, metadata, 'Metadata'),
            environment: lib.checkEnvironment(context, environment)
        });

        const response = await lib.request(context, { method: 'POST', path: '/api/public/scores', data: [score] });
        const data = response.data || {};
        if (response.status === 207 || Number(data.rejected) > 0) {
            const reasons = (Array.isArray(data.errors) ? data.errors : [])
                .map(error => error && error.message)
                .filter(Boolean);
            throw new context.CancelError(`Langfuse rejected the score${reasons.length ? ': ' + reasons.join('; ') : '.'}`);
        }

        // The score as sent; a boolean score is sent as 1/0 and read back as true/false.
        return context.sendJson({
            ...score,
            value: type === 'BOOLEAN' ? scoreValue === 1 : scoreValue
        }, 'out');
    }
};
