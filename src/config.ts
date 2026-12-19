// Loads and validates deployment.yaml: the JSON Schema (schemas/deployment.schema.json) checks shape and types, the
// code below checks what a schema cannot (placeholders, domain rules, the origin security contract).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';
import { parse as parseYaml } from 'yaml';
import { checkAppHostname, checkContentZone } from './origins.ts';

export const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
/** The example configuration, kept in step with the user template's deployment.yaml. */
export const EXAMPLE_DEPLOYMENT_FILE = `${REPO_ROOT}examples/deployment.yaml`;
/** The workflows point OA_DEPLOYMENT_FILE at the user's deployment.yaml; locally the example is the default. */
export const DEFAULT_DEPLOYMENT_FILE = process.env.OA_DEPLOYMENT_FILE || EXAMPLE_DEPLOYMENT_FILE;
const SCHEMA_FILE = `${REPO_ROOT}schemas/deployment.schema.json`;

export interface DeploymentConfig {
  apiVersion: 'deploy.open-artifacts.ai/v1alpha1';
  application: { repository: string; version: string; commit?: string };
  provider: 'cloudflare';
  /** `app`: the app's host name (a Custom Domain); left out, the Worker's workers.dev address. `content`: the content zone. */
  domains: { app?: string; content: string };
  settings: {
    ownerName?: string;
    owners?: string[];
    signup?: string;
    publicAccess: boolean;
    linkMaxRole?: 'editor' | 'commenter' | 'viewer';
    trashDays?: number;
    siteName?: string;
    siteIcon?: string;
  };
  cloudflare: { workerName: string; databaseName: string };
}

/** `template`: the file as committed in the template (placeholders allowed). `deploy`: ready to deploy. */
export type ValidationMode = 'template' | 'deploy';

export class ConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`deployment.yaml is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

const PLACEHOLDER = /^<[^>]*>$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Matches upstream `OA_SITE_NAME`: one non-blank line of at most 80 characters, no control characters. */
function checkSiteName(name: string): string[] {
  if (CONTROL_CHARS.test(name)) return ['settings.siteName: must be one line of text without control characters'];
  if (name.trim().length === 0) return ['settings.siteName: must not be blank'];
  return [];
}

/** Matches upstream `OA_SITE_ICON`: an https URL without credentials or control characters. */
function checkSiteIcon(raw: string): string[] {
  if (CONTROL_CHARS.test(raw)) return ['settings.siteIcon: must not contain control characters'];
  if (raw !== raw.trim()) return ['settings.siteIcon: must not have leading or trailing whitespace'];
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return [`settings.siteIcon: "${raw}" is not a URL`];
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    return [`settings.siteIcon: must be an https URL without credentials (for example https://example.com/icon.png), not "${raw}"`];
  }
  return [];
}

let compiled: ReturnType<Ajv['compile']> | undefined;
function schemaValidator() {
  if (!compiled) {
    const ajv = new Ajv({ allErrors: true, strict: true });
    compiled = ajv.compile(JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')));
  }
  return compiled;
}

/** Every string in the document that is still a `<placeholder>`, by path. */
function placeholders(value: unknown, path: string): string[] {
  if (typeof value === 'string') return PLACEHOLDER.test(value.trim()) ? [path] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => placeholders(v, `${path}[${i}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => placeholders(v, path ? `${path}.${k}` : k));
  return [];
}

/** Validates a parsed document. Throws ConfigError listing every problem found. */
export function validateDeployment(document: unknown, mode: ValidationMode): DeploymentConfig {
  const validate = schemaValidator();
  if (!validate(document)) {
    const problems = (validate.errors ?? []).map((e) => {
      const where = e.instancePath ? e.instancePath.slice(1).replaceAll('/', '.') : '(root)';
      const extra = e.keyword === 'additionalProperties' ? ` (${String((e.params as { additionalProperty: string }).additionalProperty)})` : '';
      const allowed = e.keyword === 'const' ? ` (${JSON.stringify((e.params as { allowedValue: unknown }).allowedValue)})` : '';
      return `${where}: ${e.message ?? 'is invalid'}${extra}${allowed}`;
    });
    throw new ConfigError(problems);
  }
  const config = document as DeploymentConfig;
  const problems: string[] = [];
  const pending = placeholders(config, '');
  if (mode === 'deploy') for (const path of pending) problems.push(`${path}: replace the placeholder before deploying`);
  const { app, content } = config.domains;
  if (!PLACEHOLDER.test(content)) problems.push(...checkContentZone(content));
  if (app !== undefined && !PLACEHOLDER.test(app) && !PLACEHOLDER.test(content) && checkContentZone(content).length === 0) problems.push(...checkAppHostname(app, content));
  const { siteName, siteIcon } = config.settings;
  if (siteName !== undefined && !PLACEHOLDER.test(siteName)) problems.push(...checkSiteName(siteName));
  if (siteIcon !== undefined && !PLACEHOLDER.test(siteIcon)) problems.push(...checkSiteIcon(siteIcon));
  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

export function loadDeployment(file: string = DEFAULT_DEPLOYMENT_FILE, mode: ValidationMode = 'deploy'): DeploymentConfig {
  let document: unknown;
  try {
    document = parseYaml(readFileSync(file, 'utf8'), { strict: true, uniqueKeys: true });
  } catch (error) {
    throw new ConfigError([`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`]);
  }
  return validateDeployment(document, mode);
}
