'use strict';

const lib = require('../../lib');

// PATCH /api/public/v2/prompts/{name}/versions/{version} { newLabels, removeLabels }. A label is
// unique across the versions of a prompt: adding it here moves it from the version that had it.
// "latest" is managed by Langfuse.
module.exports = {

    async receive(context) {

        const { name, version, addLabels, removeLabels } = context.messages.in.content;

        if (!name) {
            throw new context.CancelError('Prompt Name is required!');
        }
        if (version === undefined || version === null || version === '') {
            throw new context.CancelError('Version is required!');
        }
        const versionNumber = lib.toNumber(context, version, 'Version', { integer: true, min: 1 });
        const newLabels = lib.toList(addLabels);
        const labelsToRemove = lib.toList(removeLabels);
        if (!newLabels && !labelsToRemove) {
            throw new context.CancelError('Set Add Labels or Remove Labels.');
        }

        await lib.request(context, {
            method: 'PATCH',
            path: `/api/public/v2/prompts/${lib.pathId(context, name, 'Prompt Name')}/versions/${versionNumber}`,
            data: lib.compact({ newLabels, removeLabels: labelsToRemove })
        });
        return context.sendJson({}, 'out');
    }
};
