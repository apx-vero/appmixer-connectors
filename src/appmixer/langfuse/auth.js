'use strict';

const lib = require('./lib');

// Langfuse authenticates with a project-scoped API key pair as HTTP Basic auth: the public key
// (pk-lf-…) is the username, the secret key (sk-lf-…) the password. Keys are created in the
// project settings: https://langfuse.com/docs/api-and-data-platform/features/public-api
// The host selects the Langfuse Cloud data region or a self-hosted instance; lib.serviceOrigin()
// checks it before any request, because the secret key is sent there.
module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            publicKey: {
                type: 'text',
                name: 'Public Key',
                tooltip: 'The public key of a Langfuse API key pair (starts with <code>pk-lf-</code>). Create one in Langfuse under <i>Project Settings → API Keys</i>.'
            },
            secretKey: {
                type: 'password',
                name: 'Secret Key',
                tooltip: 'The secret key of the same API key pair (starts with <code>sk-lf-</code>). Langfuse shows it only once, when the key is created.'
            },
            host: {
                type: 'text',
                name: 'Host',
                tooltip: 'The address of your Langfuse instance. Leave empty for Langfuse Cloud EU (<code>https://cloud.langfuse.com</code>). US: <code>https://us.cloud.langfuse.com</code>, Japan: <code>https://jp.cloud.langfuse.com</code>, HIPAA: <code>https://hipaa.cloud.langfuse.com</code>. Self-hosted: your https address, e.g. <code>https://langfuse.example.com</code>.'
            }
        },

        accountNameFromProfileInfo: 'name',

        // The project of the key names the account, with the organization and the host.
        requestProfileInfo: async (context) => {

            const origin = lib.serviceOrigin(context.host);
            const { data } = await context.httpRequest({
                method: 'GET',
                url: `${origin}/api/public/projects`,
                headers: { 'Accept': 'application/json', ...lib.authHeaders(context) }
            });
            const project = data && Array.isArray(data.data) ? data.data[0] : undefined;
            const host = new URL(origin).host;
            if (!project) {
                return { name: host };
            }
            const organization = project.organization && project.organization.name;
            return {
                id: project.id,
                name: `${organization ? organization + ' / ' : ''}${project.name} (${host})`,
                projectId: project.id,
                projectName: project.name,
                organizationName: organization
            };
        },

        // The same read: a wrong key pair answers 401, an organization-scoped key no project.
        validate: async (context) => {

            const origin = lib.serviceOrigin(context.host);
            let data;
            try {
                ({ data } = await context.httpRequest({
                    method: 'GET',
                    url: `${origin}/api/public/projects`,
                    headers: { 'Accept': 'application/json', ...lib.authHeaders(context) }
                }));
            } catch (err) {
                const status = err.response && err.response.status;
                if (status === 401) {
                    throw new Error(`Langfuse at ${origin} rejected the API key pair. Check the public and secret key and the host (each Langfuse Cloud region has its own keys).`);
                }
                throw err;
            }
            if (!data || !Array.isArray(data.data) || !data.data.length) {
                throw new Error('This API key has no project. Use a project-scoped API key (Project Settings → API Keys).');
            }
            return true;
        }
    }
};
