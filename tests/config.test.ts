import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { ConfigError, EXAMPLE_DEPLOYMENT_FILE, loadDeployment, validateDeployment } from '../src/config.ts';
import { validConfig, writeYaml } from './helpers.ts';

function problemsOf(fn: () => unknown): string[] {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ConfigError, `expected ConfigError, got ${String(error)}`);
    return error.problems;
  }
  assert.fail('expected the configuration to be refused');
}

function withChange(change: (c: Record<string, any>) => void): Record<string, any> {
  const config = structuredClone(validConfig()) as Record<string, any>;
  change(config);
  return config;
}

describe('deployment.yaml', () => {
  it('the committed template passes static validation but is refused for a deploy until its placeholder is replaced', () => {
    const config = loadDeployment(EXAMPLE_DEPLOYMENT_FILE, 'template');
    assert.equal(config.provider, 'cloudflare');
    assert.equal(config.settings.publicAccess, false);
    const problems = problemsOf(() => loadDeployment(EXAMPLE_DEPLOYMENT_FILE, 'deploy'));
    assert.deepEqual(problems, ['domains.content: replace the placeholder before deploying']);
  });

  it('the committed template pins the release tag to a full commit SHA', () => {
    const document = parse(readFileSync(EXAMPLE_DEPLOYMENT_FILE, 'utf8'));
    assert.match(document.application.commit, /^[0-9a-f]{40}$/);
    assert.match(document.application.version, /^v\d+\.\d+\.\d+$/);
  });

  it('accepts a complete configuration for a deploy', () => {
    assert.equal(validateDeployment(validConfig(), 'deploy').domains.content, 'example-content.net');
    assert.equal(validateDeployment(validConfig(), 'deploy').domains.app, undefined, 'no app host name: the workers.dev address');
  });

  it('refuses missing required fields', () => {
    const problems = problemsOf(() => validateDeployment(withChange((c) => delete c.settings.publicAccess), 'deploy'));
    assert.ok(problems.some((p) => p.includes("must have required property 'publicAccess'")), problems.join('\n'));
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => delete c.cloudflare), 'deploy')).length > 0);
  });

  it('refuses unknown fields, including an attempt to put a secret in the file', () => {
    const problems = problemsOf(() => validateDeployment(withChange((c) => (c.settings.signingKeys = 'x'.repeat(40))), 'template'));
    assert.ok(problems.some((p) => p.includes('additional properties') && p.includes('signingKeys')), problems.join('\n'));
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.extra = true)), 'template')).length > 0);
  });

  it('accepts a release tag without a commit: the build then resolves the tag', () => {
    const config = validateDeployment(withChange((c) => delete c.application.commit), 'deploy');
    assert.equal(config.application.commit, undefined);
    assert.equal(config.application.version, 'v0.23.0');
  });

  it('refuses floating versions and malformed commits', () => {
    for (const [field, value] of [
      ['version', 'latest'],
      ['version', 'main'],
      ['version', '0.23.0'],
      ['commit', 'main'],
      ['commit', '985c551b'],
      ['commit', 'HEAD'],
    ] as const) {
      const problems = problemsOf(() => validateDeployment(withChange((c) => (c.application[field] = value)), 'template'));
      assert.ok(problems.some((p) => p.startsWith(`application.${field}`)), `${field}=${value}: ${problems.join('; ')}`);
    }
  });

  it('refuses an unsupported provider, and the old object form of domains', () => {
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.provider = 'aws')), 'template')).some((p) => p.startsWith('provider')));
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.domains.app = { mode: 'workers-dev' })), 'template')).some((p) => p.startsWith('domains.app')));
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.domains.content = { zone: 'example-content.net' })), 'template')).some((p) => p.startsWith('domains.content')));
  });

  it('accepts an app host name of another site, at a zone apex or under it', () => {
    for (const app of ['artifacts.example.com', 'example.com', 'artifacts.example.co.uk', 'a.b.example.com']) {
      assert.equal(validateDeployment(withChange((c) => (c.domains.app = app)), 'deploy').domains.app, app);
    }
  });

  it('refuses an app host name on the content zone\'s site, on workers.dev, or malformed', () => {
    for (const app of ['app.example-content.net', 'example-content.net', 'art-x.example-content.net']) {
      assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.domains.app = app)), 'deploy')).some((p) => p.startsWith('domains.app') && /same site/.test(p)), app);
    }
    for (const app of ['oa.acme.workers.dev', 'https://oa.example.com', 'OA.example.com', '*.example.com', 'co.uk', '192.0.2.1', '']) {
      assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.domains.app = app)), 'deploy')).some((p) => p.startsWith('domains.app')), app);
    }
  });

  it('refuses invalid settings values', () => {
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.settings.signup = 'everyone')), 'template')).length > 0);
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.settings.linkMaxRole = 'owner')), 'template')).length > 0);
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.settings.publicAccess = 'false')), 'template')).length > 0);
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.settings.owners = ['not-an-email'])), 'template')).length > 0);
    assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.cloudflare.workerName = 'Open_Artifacts')), 'template')).length > 0);
  });

  it('accepts optional siteName and siteIcon when valid', () => {
    const config = validateDeployment(
      withChange((c) => {
        c.settings.siteName = 'Acme Artifacts';
        c.settings.siteIcon = 'https://cdn.example.com:8443/icons/site.svg?v=1';
      }),
      'deploy',
    );
    assert.equal(config.settings.siteName, 'Acme Artifacts');
    assert.equal(config.settings.siteIcon, 'https://cdn.example.com:8443/icons/site.svg?v=1');

    const maxLen = 'a'.repeat(80);
    assert.equal(validateDeployment(withChange((c) => (c.settings.siteName = maxLen)), 'deploy').settings.siteName, maxLen);
  });

  it('refuses invalid siteName values', () => {
    for (const siteName of ['', '   ', 'a'.repeat(81), 'Line 1\nLine 2', 'Line 1\rLine 2', 'Tab\there', 'Null\u0000byte', 'Del\u007fchar', 123]) {
      const problems = problemsOf(() => validateDeployment(withChange((c) => (c.settings.siteName = siteName)), 'template'));
      assert.ok(problems.some((p) => p.startsWith('settings.siteName')), `${JSON.stringify(siteName)}: ${problems.join('; ')}`);
    }
    assert.doesNotThrow(() => validateDeployment(withChange((c) => (c.settings.siteName = '<your site name>')), 'template'));
    assert.deepEqual(
      problemsOf(() => validateDeployment(withChange((c) => (c.settings.siteName = '<your site name>')), 'deploy')),
      ['settings.siteName: replace the placeholder before deploying'],
    );
  });

  it('refuses invalid siteIcon values', () => {
    for (const siteIcon of [
      '',
      '   ',
      'not-a-url',
      '/icon.png',
      'http://example.com/icon.png',
      'data:image/png;base64,iVBORw0KGgo=',
      'javascript:alert(1)',
      'https://',
      'https://user:pass@example.com/icon.png',
      'https://user@example.com/icon.png',
      'https://:pass@example.com/icon.png',
      'https://example.com/icon.png\n',
      'https://example.com/\ticon.png',
      'https://example.com/\u0000icon.png',
      ' https://example.com/icon.png',
      'https://example.com/icon.png ',
      42,
    ]) {
      const problems = problemsOf(() => validateDeployment(withChange((c) => (c.settings.siteIcon = siteIcon)), 'template'));
      assert.ok(problems.some((p) => p.startsWith('settings.siteIcon')), `${JSON.stringify(siteIcon)}: ${problems.join('; ')}`);
    }
    assert.doesNotThrow(() => validateDeployment(withChange((c) => (c.settings.siteIcon = '<your icon url>')), 'template'));
    assert.deepEqual(
      problemsOf(() => validateDeployment(withChange((c) => (c.settings.siteIcon = '<your icon url>')), 'deploy')),
      ['settings.siteIcon: replace the placeholder before deploying'],
    );
  });

  it('refuses placeholders anywhere for a deploy', () => {
    const problems = problemsOf(() => validateDeployment(withChange((c) => (c.settings.ownerName = '<your name>')), 'deploy'));
    assert.deepEqual(problems, ['settings.ownerName: replace the placeholder before deploying']);
  });

  it('refuses invalid content zones', () => {
    for (const zone of ['https://example.net', 'Example.net', '*.example.net', 'example', 'co.uk', 'github.io', '192.0.2.1', 'example.net/']) {
      assert.ok(problemsOf(() => validateDeployment(withChange((c) => (c.domains.content = zone)), 'template')).some((p) => p.startsWith('domains.content')), zone);
    }
    assert.doesNotThrow(() => validateDeployment(withChange((c) => (c.domains.content = 'example-content.co.uk')), 'deploy'));
  });

  it('reports YAML errors and duplicate keys instead of guessing', () => {
    const file = writeYaml('apiVersion: deploy.open-artifacts.ai/v1alpha1\nprovider: cloudflare\nprovider: cloudflare\n');
    assert.ok(problemsOf(() => loadDeployment(file, 'template'))[0]!.startsWith('cannot read'));
  });
});
