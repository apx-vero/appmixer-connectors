'use strict';

const lib = require('../../lib');

// POST /api/public/comments. The comment needs the project ID, which comes from the API key's
// project (GET /api/public/projects, cached).
const MAX_LENGTH = 5000;

module.exports = {

    async receive(context) {

        const { objectType, objectId, content } = context.messages.in.content;

        if (!objectType) {
            throw new context.CancelError('Object Type is required!');
        }
        if (!objectId) {
            throw new context.CancelError('Object ID is required!');
        }
        if (!content) {
            throw new context.CancelError('Comment is required!');
        }
        if (String(content).length > MAX_LENGTH) {
            throw new context.CancelError(`Comment must be at most ${MAX_LENGTH} characters long.`);
        }

        const project = await lib.getProject(context);
        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/api/public/comments',
            data: {
                projectId: project.id,
                // Langfuse checks the type against the upper-case enum TRACE / OBSERVATION / SESSION.
                objectType: String(objectType).trim().toUpperCase(),
                objectId: String(objectId).trim(),
                content: String(content)
            }
        });
        return context.sendJson({ id: data && data.id }, 'out');
    }
};
