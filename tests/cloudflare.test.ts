// The Cloudflare module's resource graph, with Pulumi mocks: what is declared, with which inputs, and what is secret.
// Mocks prove the program's intent, not the provider's behaviour: tests/provider.test.ts runs the real provider.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as pulumi from '@pulumi/pulumi';
import { deployCloudflare, type DeploymentOutputs } from '../infra/cloudflare.ts';
import { verifyRelease } from '../src/release.ts';
import { makeRelease, SECRETS_ENV, SOURCE, validConfig, validContext } from './helpers.ts';

/** Pulumi's marker for a secret value in serialized inputs. */
const SECRET_SIG = '4dabf18193072939515e22adb298388d';

interface Registered {
  type: string;
  name: string;
  inputs: Record<string, any>;
}

async function run(
  contextOverrides: Parameters<typeof validContext>[0] = {},
  app?: string,
  settingsOverrides: Partial<ReturnType<typeof validConfig>['settings']> = {},
): Promise<{ resources: Registered[]; outputs: DeploymentOutputs }> {
  const resources: Registered[] = [];
  pulumi.runtime.setMocks(
    {
      newResource(args) {
        resources.push({ type: args.type, name: args.name, inputs: args.inputs });
        const state = args.type.endsWith('D1Database') ? { ...args.inputs, uuid: 'db-uuid' } : args.inputs;
        return { id: `${args.name}-id`, state };
      },
      call(args) {
        return args.inputs;
      },
    },
    'open-artifacts',
    'test',
    false,
  );
  const release = verifyRelease(makeRelease(), { source: SOURCE });
  const config = validConfig();
  if (app !== undefined) config.domains.app = app;
  Object.assign(config.settings, settingsOverrides);
  const outputs = deployCloudflare({ config, release, context: validContext(contextOverrides), secrets: { ...SECRETS_ENV } });
  await new Promise<void>((resolve) => outputs.appUrl.apply(() => resolve()));
  await new Promise((resolve) => setTimeout(resolve, 50));
  return { resources, outputs };
}

const byType = (resources: Registered[], suffix: string) => resources.filter((r) => r.type.endsWith(suffix));
const unwrap = (value: any) => (value && typeof value === 'object' && SECRET_SIG in value ? value.value : value);

describe('Cloudflare resource graph', () => {
  it('declares one of each resource, with stable logical names', async () => {
    const { resources } = await run();
    assert.deepEqual(resources.map((r) => `${r.type.split(':').at(-1)}/${r.name}`).sort(), [
      'D1Database/database',
      'DnsRecord/content-wildcard',
      'WorkersCronTrigger/schedules',
      'WorkersRoute/content-route',
      'WorkersScript/worker',
      'WorkersScriptSubdomain/workers-dev',
    ]);
  });

  it('names the Worker and the database from deployment.yaml, never from the application version', async () => {
    const { resources } = await run();
    assert.equal(byType(resources, 'WorkersScript')[0]!.inputs.scriptName, 'open-artifacts');
    assert.equal(byType(resources, 'D1Database')[0]!.inputs.name, 'open-artifacts');
    assert.ok(!JSON.stringify(byType(resources, 'D1Database')[0]!.inputs).includes('0.23.0'));
  });

  it('binds D1, both Durable Object classes and the assets as upstream declares them', async () => {
    const { resources } = await run();
    const bindings = unwrap(byType(resources, 'WorkersScript')[0]!.inputs.bindings) as { type: string; name: string; [k: string]: unknown }[];
    const of = (name: string) => bindings.find((b) => b.name === name);
    assert.deepEqual(of('DB'), { type: 'd1', name: 'DB', id: 'db-uuid' });
    assert.deepEqual(of('ROOMS'), { type: 'durable_object_namespace', name: 'ROOMS', className: 'ArtifactObject' });
    assert.deepEqual(of('HUB'), { type: 'durable_object_namespace', name: 'HUB', className: 'SiteHubObject' });
    assert.deepEqual(of('ASSETS'), { type: 'assets', name: 'ASSETS' });
    assert.equal(of('OA_APP_ORIGIN')?.text, 'https://open-artifacts.example-account.workers.dev');
    assert.equal(of('OA_CONTENT_ORIGIN')?.text, 'https://{id}.example-content.net');
    assert.equal(of('OA_PUBLIC_ACCESS')?.text, 'false');
    assert.equal(of('OA_SIGNING_KEYS')?.type, 'secret_text');
    assert.equal(of('OA_OWNER_KEY')?.type, 'secret_text');
    assert.equal(of('OA_SITE_NAME'), undefined);
    assert.equal(of('OA_SITE_ICON'), undefined);
  });

  it('binds OA_SITE_NAME and OA_SITE_ICON as plain_text Worker variables when configured', async () => {
    const { resources } = await run({}, undefined, { siteName: 'Acme Artifacts', siteIcon: 'https://example.com/icon.png' });
    const bindings = unwrap(byType(resources, 'WorkersScript')[0]!.inputs.bindings) as { type: string; name: string; [k: string]: unknown }[];
    const of = (name: string) => bindings.find((b) => b.name === name);
    assert.deepEqual(of('OA_SITE_NAME'), { type: 'plain_text', name: 'OA_SITE_NAME', text: 'Acme Artifacts' });
    assert.deepEqual(of('OA_SITE_ICON'), { type: 'plain_text', name: 'OA_SITE_ICON', text: 'https://example.com/icon.png' });
  });

  it('marks the bindings secret, because they carry the application secrets', async () => {
    const { resources } = await run();
    const bindings = byType(resources, 'WorkersScript')[0]!.inputs.bindings;
    assert.ok(bindings && typeof bindings === 'object' && SECRET_SIG in bindings, 'bindings must be a Pulumi secret');
  });

  it('keeps the upstream runtime contract: modules, compatibility, assets', async () => {
    const { resources } = await run();
    const worker = byType(resources, 'WorkersScript')[0]!.inputs;
    assert.equal(worker.mainModule, 'worker.js');
    assert.match(worker.contentSha256, /^[0-9a-f]{64}$/);
    assert.equal(worker.files['sheets.wasm'].contentType, 'application/wasm');
    assert.equal(worker.compatibilityDate, '2026-11-01');
    assert.deepEqual(worker.compatibilityFlags, ['nodejs_compat', 'enable_request_signal', 'request_signal_passthrough']);
    assert.deepEqual(worker.assets.config.runWorkerFirst, ['/_open-artifacts/shell/index.html']);
    assert.equal(worker.assets.config.htmlHandling, 'none');
    assert.match(worker.assets.config.headers, /X-Content-Type-Options: nosniff/);
    assert.ok(!worker.contentFile.startsWith('/') && !worker.assets.directory.startsWith('/'), 'paths are relative so state does not depend on the runner');
  });

  it('applies the v1 migration to a new Worker and none to a Worker already at v1', async () => {
    const fresh = await run();
    assert.deepEqual(byType(fresh.resources, 'WorkersScript')[0]!.inputs.migrations, { newTag: 'v1', newSqliteClasses: ['ArtifactObject', 'SiteHubObject'] });
    const existing = await run({ liveMigrationTag: 'v1', inventory: { workerExists: true, databaseExists: true, dnsRecords: [], routes: [], appRecords: [], appCustomDomains: [] } });
    assert.equal(byType(existing.resources, 'WorkersScript')[0]!.inputs.migrations, undefined);
  });

  it('routes the whole content zone through one proxied wildcard record, and keeps the upstream cron', async () => {
    const { resources } = await run();
    assert.deepEqual(byType(resources, 'DnsRecord')[0]!.inputs, {
      zoneId: 'fedcba9876543210fedcba9876543210',
      name: '*.example-content.net',
      type: 'AAAA',
      content: '100::',
      proxied: true,
      ttl: 1,
      comment: 'Open Artifacts content origin, managed by Pulumi',
    });
    assert.deepEqual(byType(resources, 'WorkersRoute')[0]!.inputs, { zoneId: 'fedcba9876543210fedcba9876543210', pattern: '*.example-content.net/*', script: 'open-artifacts' });
    assert.deepEqual(byType(resources, 'WorkersCronTrigger')[0]!.inputs.schedules, [{ cron: '17 * * * *' }]);
    assert.deepEqual(byType(resources, 'WorkersScriptSubdomain')[0]!.inputs, { accountId: '0123456789abcdef0123456789abcdef', scriptName: 'open-artifacts', enabled: true, previewsEnabled: false });
  });

  it('outputs addresses and versions, and nothing secret', async () => {
    const { outputs } = await run();
    const value = <T>(o: pulumi.Output<T>) => new Promise<T>((resolve) => o.apply(resolve));
    assert.equal(await value(outputs.appUrl), 'https://open-artifacts.example-account.workers.dev');
    assert.equal(await value(outputs.healthCheckUrl), 'https://open-artifacts.example-account.workers.dev/__open-artifacts/health');
    assert.equal(outputs.applicationVersion, '0.23.0');
    assert.equal(outputs.sourceCommit, SOURCE.commit);
    for (const output of [outputs.appUrl, outputs.contentOrigin, outputs.cloudflare.databaseId, outputs.cloudflare.workerName]) {
      assert.equal(await (output as any).isSecret, false);
    }
    const serialized = JSON.stringify({ ...outputs, appUrl: undefined, contentOrigin: undefined, healthCheckUrl: undefined, cloudflare: { ...outputs.cloudflare, workerName: undefined, databaseName: undefined, databaseId: undefined } });
    assert.ok(!serialized.includes(SECRETS_ENV.OA_SIGNING_KEYS) && !serialized.includes(SECRETS_ENV.OA_OWNER_KEY));
  });

  it('puts the app on a Custom Domain of its own zone and turns workers.dev off, as an update, never a delete', async () => {
    const appZone = { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', name: 'example.com' };
    const { resources, outputs } = await run({ appZone }, 'artifacts.example.com');
    assert.deepEqual(byType(resources, 'WorkersCustomDomain').map((r) => [r.name, r.inputs]), [
      ['app-domain', { accountId: '0123456789abcdef0123456789abcdef', hostname: 'artifacts.example.com', service: 'open-artifacts', zoneId: appZone.id }],
    ]);
    // Same logical name as on workers.dev, only `enabled` changes: switching is an update the plan gate allows.
    assert.deepEqual(byType(resources, 'WorkersScriptSubdomain').map((r) => [r.name, r.inputs.enabled]), [['workers-dev', false]]);
    const value = <T>(o: pulumi.Output<T>) => new Promise<T>((resolve) => o.apply(resolve));
    assert.equal(await value(outputs.appUrl), 'https://artifacts.example.com');
    assert.equal(outputs.disabledWorkersDevUrl, 'https://open-artifacts.example-account.workers.dev');
    const vars = Object.fromEntries((unwrap(byType(resources, 'WorkersScript')[0]!.inputs.bindings) as any[]).filter((b) => b.type === 'plain_text').map((b) => [b.name, b.text]));
    assert.equal(vars.OA_APP_ORIGIN, 'https://artifacts.example.com');
    assert.equal(vars.OA_CONTENT_ORIGIN, 'https://{id}.example-content.net');
    assert.ok(!('OA_CONTENT_SAME_SITE' in vars));
  });

  it('exports every output as a stack output, so the smoke test and the summary see it', async () => {
    const { outputs } = await run();
    const exported = [...readFileSync(new URL('../infra/index.ts', import.meta.url), 'utf8').matchAll(/^export const (\w+) = outputs\.(\w+);$/gm)];
    assert.ok(exported.every(([, name, key]) => name === key), 'an export renames its output');
    assert.deepEqual(exported.map(([, name]) => name).sort(), Object.keys(outputs).sort());
  });

  it('refuses an app host name without the zone preflight found', async () => {
    await assert.rejects(run({}, 'artifacts.example.com'), /no app zone/);
  });

  it('refuses a live migration tag the release does not know', async () => {
    await assert.rejects(run({ liveMigrationTag: 'v7' }), /not in this release's migrations/);
  });
});
