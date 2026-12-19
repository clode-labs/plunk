import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const {getCallerIdentity, sesConfigs, stsConfigs} = vi.hoisted(() => ({
  getCallerIdentity: vi.fn(),
  sesConfigs: [] as Record<string, unknown>[],
  stsConfigs: [] as Record<string, unknown>[],
}));

vi.mock('@aws-sdk/client-sts', () => ({
  STS: class {
    getCallerIdentity = getCallerIdentity;
    constructor(config: Record<string, unknown>) {
      stsConfigs.push(config);
    }
  },
}));

vi.mock('@aws-sdk/client-ses', () => ({
  SES: class {
    constructor(config: Record<string, unknown>) {
      sesConfigs.push(config);
    }
  },
}));

/**
 * The account id is looked up once through STS and cached, since every SNS message is checked
 * against it. A failed lookup must not be cached, or one network blip would reject every SES
 * event until the API restarts.
 */
describe('SESService - getAwsAccountId', () => {
  // The cache lives in the module, so each test loads a fresh copy
  async function load() {
    vi.resetModules();
    return (await import('../SESService')).getAwsAccountId;
  }

  beforeEach(() => {
    getCallerIdentity.mockReset();
  });

  it('looks the account up once and caches it', async () => {
    getCallerIdentity.mockResolvedValue({Account: '111111111111'});
    const getAwsAccountId = await load();

    await expect(getAwsAccountId()).resolves.toBe('111111111111');
    await expect(getAwsAccountId()).resolves.toBe('111111111111');

    expect(getCallerIdentity).toHaveBeenCalledOnce();
  });

  it('shares one lookup between concurrent callers', async () => {
    getCallerIdentity.mockResolvedValue({Account: '111111111111'});
    const getAwsAccountId = await load();

    await Promise.all([getAwsAccountId(), getAwsAccountId(), getAwsAccountId()]);

    expect(getCallerIdentity).toHaveBeenCalledOnce();
  });

  it('tries again after a failed lookup', async () => {
    getCallerIdentity.mockRejectedValueOnce(new Error('STS unreachable')).mockResolvedValue({Account: '111111111111'});
    const getAwsAccountId = await load();

    await expect(getAwsAccountId()).rejects.toThrow('STS unreachable');
    await expect(getAwsAccountId()).resolves.toBe('111111111111');

    expect(getCallerIdentity).toHaveBeenCalledTimes(2);
  });

  it('treats a response without an account as a failed lookup', async () => {
    getCallerIdentity.mockResolvedValueOnce({}).mockResolvedValue({Account: '111111111111'});
    const getAwsAccountId = await load();

    await expect(getAwsAccountId()).rejects.toThrow('GetCallerIdentity returned no account');
    await expect(getAwsAccountId()).resolves.toBe('111111111111');
  });
});

/**
 * Static keys are used only when both are set; otherwise neither client gets `credentials`,
 * so the SDK default chain (IRSA, instance profile, AWS_PROFILE) supplies them.
 */
describe('SESService - credentials', () => {
  async function load() {
    vi.resetModules();
    sesConfigs.length = 0;
    stsConfigs.length = 0;
    await import('../SESService');
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('passes static credentials to SES and STS when both keys are set', async () => {
    vi.stubEnv('AWS_SES_ACCESS_KEY_ID', 'AKIDEXAMPLE');
    vi.stubEnv('AWS_SES_SECRET_ACCESS_KEY', 'secret');
    await load();

    const credentials = {accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret'};
    expect(sesConfigs).toEqual([expect.objectContaining({credentials})]);
    expect(stsConfigs).toEqual([expect.objectContaining({credentials})]);
  });

  it('leaves credentials to the default chain when one key is missing', async () => {
    vi.stubEnv('AWS_SES_ACCESS_KEY_ID', 'AKIDEXAMPLE');
    vi.stubEnv('AWS_SES_SECRET_ACCESS_KEY', '');
    await load();

    expect(sesConfigs).toHaveLength(1);
    expect(stsConfigs).toHaveLength(1);
    expect(sesConfigs[0]).not.toHaveProperty('credentials');
    expect(stsConfigs[0]).not.toHaveProperty('credentials');
  });
});
