import type { IAuthenticateGeneric, ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow';

/** n8n expression: the Base URL when it is https (or http on localhost), else an address that cannot resolve. */
const CREDENTIAL_TEST_BASE_URL =
  "={{ /^(https:\\/\\/|http:\\/\\/(localhost|127\\.0\\.0\\.1|\\[::1\\])(:\\d+)?(\\/|$))/.test($credentials.baseUrl) ? $credentials.baseUrl : 'https://base-url-must-use-https.invalid' }}";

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
      description:
        'Leave as is unless UniLink support gave you another address. Must start with https:// (http:// only for localhost): the API key is sent with every request, so plain http would expose it. The node refuses any other address, and the credential test sends nothing to it.',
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
      // The same https rule as the node: a non-https address is swapped for a host that cannot resolve, so the
      // test fails without sending the key in clear text.
      baseURL: CREDENTIAL_TEST_BASE_URL,
      url: '/mcp',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2025-06-18' },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    },
  };
}
