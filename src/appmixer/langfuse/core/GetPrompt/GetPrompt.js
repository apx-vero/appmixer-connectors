'use strict';

const lib = require('../../lib');

// GET /api/public/v2/prompts/{promptName}?label=|version= (prompt dependencies resolved). The name
// may hold a folder path ("support/answer"); the whole name is one URL-encoded path segment.
module.exports = {

    async receive(context) {

        const { name, label, version, variables } = context.messages.in.content;

        if (!name) {
            throw new context.CancelError('Prompt Name is required!');
        }
        const versionNumber = lib.toNumber(context, version, 'Version', { integer: true, min: 1 });

        const { data } = await lib.request(context, {
            path: `/api/public/v2/prompts/${lib.pathId(context, name, 'Prompt Name')}`,
            params: lib.compact({
                version: versionNumber,
                label: versionNumber === undefined ? (label || undefined) : undefined
            })
        });

        return context.sendJson(lib.mapPrompt(data, lib.kvToObject(variables)), 'out');
    }
};
