import type { IAuthenticateGeneric, ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow';

export class UniLinkApi implements ICredentialType {
  name = 'uniLinkApi';

  displayName = 'UniLink API';

  documentationUrl = 'https://www.npmjs.com/package/n8n-nodes-unilink';

  properties: INodeProperties[] = [
    {
      displayName: 'API Key',
      name: 'apiKey',
      type: 'string',
      typeOptions: { password: true },
      default: '',
      required: true,
      description:
        'Create it in the UniLink Dashboard: Settings > Developer API, for all profiles, with the profile:read, social:read and social:write scopes',
    },
    {
      displayName: 'Base URL',
      name: 'baseUrl',
      type: 'string',
      default: 'https://unilink.us',
      description: 'Leave as is unless UniLink support gave you another address',
    },
  ];

  // The key goes in the X-API-Key header only: never in the URL, never together with an Authorization header.
  authenticate: IAuthenticateGeneric = {
    type: 'generic',
    properties: {
      headers: { 'X-API-Key': '={{$credentials.apiKey}}' },
    },
  };

  test: ICredentialTestRequest = {
    request: {
      baseURL: '={{$credentials.baseUrl}}',
      url: '/mcp',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2025-06-18' },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    },
  };
}
