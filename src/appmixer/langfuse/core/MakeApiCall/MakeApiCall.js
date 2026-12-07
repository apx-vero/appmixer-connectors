'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { url, method, headers, parameters, body } = context.messages.in.content;

        if (!url) {
            throw new context.CancelError('API Endpoint Path is required!');
        }
        if (!method) {
            throw new context.CancelError('HTTP Method is required!');
        }

        // The account's API key is attached to every request below, so the target has to be
        // pinned to the account's Langfuse origin. Without this an absolute URL pointing at
        // another host would leak the secret key.
        const targetUrl = lib.resolveApiUrl(context, url);

        const response = await lib.request(context, {
            method,
            url: targetUrl,
            headers: lib.kvToObject(headers),
            params: lib.kvToObject(parameters),
            data: body ? lib.parseJsonInput(context, body, 'Request Body') : undefined
        }, { maxRetries: 0 });

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers,
            body: response.data
        }, 'out');
    }
};
