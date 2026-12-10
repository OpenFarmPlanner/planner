import { computeBaseURL } from './httpClient';

/** Public API reference (Redoc) served by the backend under the API prefix. */
export const API_DOCS_URL = `${computeBaseURL(import.meta.env.PROD, import.meta.env.VITE_API_BASE_URL, import.meta.env.BASE_URL)}/docs/`;

/**
 * Docs for the crop-library token specifically. This token's endpoints are
 * deliberately not published in the generated reference at `API_DOCS_URL`
 * (it is filtered to the `ProjectApiToken` allowlist — see
 * `docs/crop-library-api-tokens.md`'s "Known limitations"), so it needs its
 * own link rather than reusing that one.
 */
export const CROP_LIBRARY_TOKEN_DOCS_URL =
  'https://github.com/OpenFarmPlanner/planner/blob/main/docs/crop-library-api-tokens.md';

/**
 * The two-step crop and variety import for scripts and agents. It is part of
 * the token documentation, which the generated reference does not contain.
 */
export const API_IMPORT_GUIDE_URL =
  'https://github.com/OpenFarmPlanner/planner/blob/main/docs/agent-api.md#the-two-step-import-flow';

/** Remote MCP Streamable HTTP endpoint path served under the API prefix. */
export const MCP_ENDPOINT_PATH = `${computeBaseURL(import.meta.env.PROD, import.meta.env.VITE_API_BASE_URL, import.meta.env.BASE_URL)}/mcp`;

/** Remote MCP integration documentation (OAuth 2.1, clients, tools, privacy). */
export const MCP_DOCS_URL =
  'https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md';
