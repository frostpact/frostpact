import { describe, expect, it } from 'vitest';
import { createECDH, randomBytes, type ECDH } from 'node:crypto';
import { giftcodeRedeemOn, loadConfig } from '../../../src/core/config.ts';
import { testPlatformKeys } from '../../helpers/platformTokens.ts';

const base = {
  DISCORD_TOKEN: 'token',
  GUILD_ID: '123456789012345678',
  ADMIN_ROLE_ID: '223456789012345678',
  DATABASE_URL: 'postgres://frostpact:frostpact@localhost:5432/frostpact',
  WHITEOUTSTATS_API_KEY: 'wos_test',
  ANTHROPIC_API_KEY: 'sk-ant-test',
};

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig(base)).toEqual({
      discordToken: 'token',
      guildId: base.GUILD_ID,
      adminRoleId: base.ADMIN_ROLE_ID,
      databaseUrl: base.DATABASE_URL,
      enabledModules: ['structure', 'members', 'events', 'tickets', 'suggestions', 'giftcodes', 'translate'],
      brandName: 'Frostpact',
      logLevel: 'info',
      gitSha: 'dev',
      configDir: 'config',
      uptimePushUrl: undefined,
      whiteoutStatsApiKey: 'wos_test',
      maxFarmAccounts: 5,
      giftcodeCanaryFid: undefined,
      giftcodeDelayMs: 2000,
      giftcodeBackfillDays: 14,
      giftcodeSignKey: undefined,
      anthropicApiKey: 'sk-ant-test',
      translateMonthlyBudgetUsd: 20,
      translateUserLimitPerHour: 30,
      translatePublicTtlMin: 10,
      translateModel: 'claude-haiku-5-5',
      translateEffort: 'low',
      writingMonthlyBudgetUsd: 10,
      writingUserLimitPerHour: 10,
      writingModel: 'claude-sonnet-5-5',
      writingEffort: 'high',
      kofiVerificationToken: undefined,
      httpPort: 8080,
      discordClientSecret: undefined,
      adminPublicUrl: undefined,
      adminPort: 8081,
      portalPublicUrl: undefined,
      portalPort: 8082,
      platform: null,
      monitorPort: 8083,
      portalOpen: false,
      portalMediaDir: '/var/cache/frostpact-media',
      portalMediaCacheMb: 2048,
      vapid: null,
    });
  });

  it('leaves the admin module out of the default modules', () => {
    expect(loadConfig(base).enabledModules).not.toContain('admin');
  });

  it('requires DISCORD_CLIENT_SECRET and ADMIN_PUBLIC_URL with the admin module', () => {
    const admin = { ...base, ENABLED_MODULES: 'structure,members,admin' };
    expect(() => loadConfig(admin)).toThrow(
      /DISCORD_CLIENT_SECRET: required when the admin module is enabled.*ADMIN_PUBLIC_URL: required/,
    );
    const config = loadConfig({
      ...admin,
      DISCORD_CLIENT_SECRET: 'client-secret',
      ADMIN_PUBLIC_URL: 'https://admin.example.org',
    });
    expect(config).toMatchObject({
      discordClientSecret: 'client-secret',
      adminPublicUrl: 'https://admin.example.org',
      adminPort: 8081,
    });
  });

  it('takes ADMIN_PUBLIC_URL as an origin, or an origin and a path, https or local http', () => {
    const url = (v: string) => loadConfig({ ...base, ADMIN_PUBLIC_URL: v }).adminPublicUrl;
    for (const good of [
      'https://admin.example.org',
      'https://example.org/s/abc',
      'http://localhost:8181/panel',
      'http://127.0.0.1:8181',
    ]) {
      expect(url(good)).toBe(good);
    }
    for (const bad of [
      'https://example.org/',
      'https://example.org/s/abc/',
      'https://example.org/S/abc',
      'https://example.org/s/abc?x=1',
      'https://example.org/s/abc#x',
      'http://example.org/panel',
      'ftp://example.org',
      'http://admin.example.org',
      'admin.example.org',
    ]) {
      expect(() => url(bad), bad).toThrow(
        /ADMIN_PUBLIC_URL: must be an origin like https:\/\/admin\.example\.org, or an origin and a path like https:\/\/example\.org\/panel \(http only for localhost\)/,
      );
    }
  });

  it('refuses the same port for the panel and the webhooks', () => {
    const admin = {
      ...base,
      ENABLED_MODULES: 'structure,members,admin',
      DISCORD_CLIENT_SECRET: 'client-secret',
      ADMIN_PUBLIC_URL: 'https://admin.example.org',
    };
    expect(loadConfig({ ...admin, ADMIN_PORT: '9091' }).adminPort).toBe(9091);
    expect(() => loadConfig({ ...admin, ADMIN_PORT: '8080' })).toThrow(
      /ADMIN_PORT: must differ from HTTP_PORT/,
    );
  });

  it('never shows the client secret in an error', () => {
    const error = (() => {
      try {
        loadConfig({ ...base, DISCORD_CLIENT_SECRET: 'client-secret', GUILD_ID: 'x' });
        return '';
      } catch (err) {
        return String(err);
      }
    })();
    expect(error).toMatch(/GUILD_ID/);
    expect(error).not.toContain('client-secret');
  });

  it('requires KOFI_VERIFICATION_TOKEN with the donations module', () => {
    const donations = { ...base, ENABLED_MODULES: 'structure,donations' };
    expect(() => loadConfig(donations)).toThrow(
      /KOFI_VERIFICATION_TOKEN: required when the donations module is enabled/,
    );
    expect(loadConfig({ ...donations, KOFI_VERIFICATION_TOKEN: 'kofi-token' }).kofiVerificationToken).toBe(
      'kofi-token',
    );
  });

  it('leaves the donations module out of the default modules', () => {
    expect(loadConfig(base).enabledModules).not.toContain('donations');
  });

  it('reads HTTP_PORT and refuses a port out of range', () => {
    expect(loadConfig({ ...base, HTTP_PORT: '9090' }).httpPort).toBe(9090);
    expect(() => loadConfig({ ...base, HTTP_PORT: '0' })).toThrow(/HTTP_PORT/);
    expect(() => loadConfig({ ...base, HTTP_PORT: '70000' })).toThrow(/HTTP_PORT/);
  });

  it('reads MONITOR_PORT and refuses the port of a listener that runs', () => {
    expect(loadConfig({ ...base, MONITOR_PORT: '9093' }).monitorPort).toBe(9093);
    expect(() => loadConfig({ ...base, MONITOR_PORT: '0' })).toThrow(/MONITOR_PORT/);
    expect(() => loadConfig({ ...base, MONITOR_PORT: '8080' })).toThrow(
      /MONITOR_PORT: must differ from HTTP_PORT, ADMIN_PORT and PORTAL_PORT/,
    );
    // The panel and the portal listen only with their modules: their ports count only then.
    expect(loadConfig({ ...base, MONITOR_PORT: '8081' }).monitorPort).toBe(8081);
    const portal = {
      ...base,
      ENABLED_MODULES: 'structure,members,admin,portal',
      DISCORD_CLIENT_SECRET: 'client-secret',
      ADMIN_PUBLIC_URL: 'https://admin.example.org',
      PORTAL_PUBLIC_URL: 'https://portal.example.org',
    };
    for (const port of ['8081', '8082']) {
      expect(() => loadConfig({ ...portal, MONITOR_PORT: port })).toThrow(
        /MONITOR_PORT: must differ from HTTP_PORT, ADMIN_PORT and PORTAL_PORT/,
      );
    }
  });

  it('turns the monitor listener off, not the start, when the unset MONITOR_PORT default is taken', () => {
    expect(loadConfig({ ...base, HTTP_PORT: '8083' }).monitorPort).toBeNull();
    const panel = {
      ...base,
      ENABLED_MODULES: 'structure,members,admin',
      DISCORD_CLIENT_SECRET: 'client-secret',
      ADMIN_PUBLIC_URL: 'https://admin.example.org',
      ADMIN_PORT: '8083',
    };
    expect(loadConfig(panel).monitorPort).toBeNull();
    // The panel does not listen without its module: its port does not count.
    expect(loadConfig({ ...base, ADMIN_PORT: '8083' }).monitorPort).toBe(8083);
    expect(loadConfig({ ...base, HTTP_PORT: '8083', MONITOR_PORT: '' }).monitorPort).toBeNull();
    expect(loadConfig({ ...base, MONITOR_PORT: '' }).monitorPort).toBe(8083);
  });

  it('refuses an explicit MONITOR_PORT that another listener uses, and reads a free one', () => {
    expect(() => loadConfig({ ...base, HTTP_PORT: '8083', MONITOR_PORT: '8083' })).toThrow(
      /MONITOR_PORT: must differ from HTTP_PORT, ADMIN_PORT and PORTAL_PORT/,
    );
    expect(loadConfig({ ...base, HTTP_PORT: '8083', MONITOR_PORT: '9000' }).monitorPort).toBe(9000);
  });

  it('splits and trims ENABLED_MODULES', () => {
    expect(loadConfig({ ...base, ENABLED_MODULES: ' structure , members,' }).enabledModules).toEqual([
      'structure',
      'members',
    ]);
  });

  it('treats an empty UPTIME_PUSH_URL as unset', () => {
    expect(loadConfig({ ...base, UPTIME_PUSH_URL: '' }).uptimePushUrl).toBeUndefined();
  });

  it('lists every invalid variable in the error', () => {
    expect(() => loadConfig({ ...base, DISCORD_TOKEN: undefined, GUILD_ID: 'abc' })).toThrow(
      /DISCORD_TOKEN.*GUILD_ID/,
    );
  });

  it('requires the structure module', () => {
    expect(() => loadConfig({ ...base, ENABLED_MODULES: 'members' })).toThrow(/structure/);
  });

  it('requires WHITEOUTSTATS_API_KEY when the members module is enabled', () => {
    expect(() => loadConfig({ ...base, WHITEOUTSTATS_API_KEY: undefined })).toThrow(/WHITEOUTSTATS_API_KEY/);
    expect(() => loadConfig({ ...base, WHITEOUTSTATS_API_KEY: '' })).toThrow(/WHITEOUTSTATS_API_KEY/);
  });

  it('does not need the key with the structure module only', () => {
    const config = loadConfig({ ...base, WHITEOUTSTATS_API_KEY: undefined, ENABLED_MODULES: 'structure' });
    expect(config.whiteoutStatsApiKey).toBeUndefined();
  });

  it('parses MAX_FARM_ACCOUNTS', () => {
    expect(loadConfig({ ...base, MAX_FARM_ACCOUNTS: '3' }).maxFarmAccounts).toBe(3);
    expect(loadConfig({ ...base, MAX_FARM_ACCOUNTS: '' }).maxFarmAccounts).toBe(5);
    expect(() => loadConfig({ ...base, MAX_FARM_ACCOUNTS: 'x' })).toThrow(/MAX_FARM_ACCOUNTS/);
    expect(() => loadConfig({ ...base, MAX_FARM_ACCOUNTS: '99' })).toThrow(/MAX_FARM_ACCOUNTS/);
    expect(() => loadConfig({ ...base, MAX_FARM_ACCOUNTS: '11' })).toThrow(/MAX_FARM_ACCOUNTS/);
    expect(loadConfig({ ...base, MAX_FARM_ACCOUNTS: '10' }).maxFarmAccounts).toBe(10);
  });

  it('parses the GIFTCODE_ variables', () => {
    const config = loadConfig({
      ...base,
      GIFTCODE_CANARY_FID: '409449988',
      GIFTCODE_DELAY_MS: '3000',
      GIFTCODE_BACKFILL_DAYS: '7',
      GIFTCODE_SIGN_KEY: 'new-key',
    });
    expect(config).toMatchObject({
      giftcodeCanaryFid: '409449988',
      giftcodeDelayMs: 3000,
      giftcodeBackfillDays: 7,
      giftcodeSignKey: 'new-key',
    });
    expect(
      loadConfig({ ...base, GIFTCODE_CANARY_FID: '', GIFTCODE_DELAY_MS: '', GIFTCODE_SIGN_KEY: '' }),
    ).toMatchObject({ giftcodeCanaryFid: undefined, giftcodeDelayMs: 2000, giftcodeSignKey: undefined });
    expect(() => loadConfig({ ...base, GIFTCODE_CANARY_FID: 'me' })).toThrow(/GIFTCODE_CANARY_FID/);
    // Never faster than one request a second.
    expect(() => loadConfig({ ...base, GIFTCODE_DELAY_MS: '500' })).toThrow(/GIFTCODE_DELAY_MS/);
    expect(() => loadConfig({ ...base, GIFTCODE_BACKFILL_DAYS: '-1' })).toThrow(/GIFTCODE_BACKFILL_DAYS/);
  });

  it('requires ANTHROPIC_API_KEY when the translate module is enabled, without showing it', () => {
    const translate = { ...base, ANTHROPIC_API_KEY: undefined, ENABLED_MODULES: 'structure,translate' };
    expect(() => loadConfig(translate)).toThrow(/ANTHROPIC_API_KEY: required when the translate module/);
    expect(() => loadConfig({ ...translate, ANTHROPIC_API_KEY: '' })).toThrow(/ANTHROPIC_API_KEY/);
    expect(loadConfig({ ...translate, ANTHROPIC_API_KEY: 'sk-ant-test' }).anthropicApiKey).toBe(
      'sk-ant-test',
    );
    // The error names what is wrong, never the value of the key.
    const error = (() => {
      try {
        loadConfig({ ...translate, ANTHROPIC_API_KEY: 'sk-ant-test', GUILD_ID: 'x' });
        return '';
      } catch (err) {
        return String(err);
      }
    })();
    expect(error).toMatch(/GUILD_ID/);
    expect(error).not.toContain('sk-ant-test');
  });

  it('parses the TRANSLATE_ variables', () => {
    const config = loadConfig({
      ...base,
      TRANSLATE_MONTHLY_BUDGET_USD: '2.5',
      TRANSLATE_USER_LIMIT_PER_HOUR: '10',
      TRANSLATE_PUBLIC_TTL_MIN: '5',
    });
    expect(config).toMatchObject({
      translateMonthlyBudgetUsd: 2.5,
      translateUserLimitPerHour: 10,
      translatePublicTtlMin: 5,
    });
    expect(
      loadConfig({ ...base, TRANSLATE_MONTHLY_BUDGET_USD: '', TRANSLATE_PUBLIC_TTL_MIN: '' }),
    ).toMatchObject({
      translateMonthlyBudgetUsd: 20,
      translatePublicTtlMin: 10,
    });
    expect(() => loadConfig({ ...base, TRANSLATE_MONTHLY_BUDGET_USD: '0' })).toThrow(
      /TRANSLATE_MONTHLY_BUDGET_USD/,
    );
    expect(() => loadConfig({ ...base, TRANSLATE_USER_LIMIT_PER_HOUR: '0' })).toThrow(
      /TRANSLATE_USER_LIMIT_PER_HOUR/,
    );
    expect(() => loadConfig({ ...base, TRANSLATE_PUBLIC_TTL_MIN: '61' })).toThrow(/TRANSLATE_PUBLIC_TTL_MIN/);
  });

  it('requires ANTHROPIC_API_KEY when the writing module is enabled', () => {
    expect(() =>
      loadConfig({ ...base, ANTHROPIC_API_KEY: undefined, ENABLED_MODULES: 'structure,writing' }),
    ).toThrow(/ANTHROPIC_API_KEY: required when the writing module is enabled/);
    expect(
      loadConfig({ ...base, ANTHROPIC_API_KEY: 'sk-ant-test', ENABLED_MODULES: 'structure,writing' })
        .enabledModules,
    ).toEqual(['structure', 'writing']);
  });

  it('reads the WRITING_ variables: Sonnet 5.5, high, $10 and 10 an hour by default', () => {
    expect(
      loadConfig({
        ...base,
        WRITING_MODEL: '',
        WRITING_EFFORT: '',
        WRITING_MONTHLY_BUDGET_USD: '',
        WRITING_USER_LIMIT_PER_HOUR: '',
      }),
    ).toMatchObject({
      writingModel: 'claude-sonnet-5-5',
      writingEffort: 'high',
      writingMonthlyBudgetUsd: 10,
      writingUserLimitPerHour: 10,
    });
    expect(
      loadConfig({
        ...base,
        WRITING_MODEL: 'claude-opus-5-5',
        WRITING_MONTHLY_BUDGET_USD: '3.5',
        WRITING_USER_LIMIT_PER_HOUR: '4',
      }),
    ).toMatchObject({
      writingModel: 'claude-opus-5-5',
      writingMonthlyBudgetUsd: 3.5,
      writingUserLimitPerHour: 4,
    });
    expect(() => loadConfig({ ...base, WRITING_EFFORT: 'max' })).toThrow(/WRITING_EFFORT/);
    expect(() => loadConfig({ ...base, WRITING_MONTHLY_BUDGET_USD: '0' })).toThrow(
      /WRITING_MONTHLY_BUDGET_USD/,
    );
  });

  it('reads the model and the effort of the translations: Haiku 5.5 and low by default', () => {
    expect(
      loadConfig({ ...base, TRANSLATE_MODEL: 'claude-opus-5-5', TRANSLATE_EFFORT: 'high' }),
    ).toMatchObject({
      translateModel: 'claude-opus-5-5',
      translateEffort: 'high',
    });
    expect(loadConfig({ ...base, TRANSLATE_MODEL: '', TRANSLATE_EFFORT: '' })).toMatchObject({
      translateModel: 'claude-haiku-5-5',
      translateEffort: 'low',
    });
    expect(() => loadConfig({ ...base, TRANSLATE_MODEL: 'claude-haiku-4-5' })).toThrow(/TRANSLATE_MODEL/);
    expect(() => loadConfig({ ...base, TRANSLATE_EFFORT: 'turbo' })).toThrow(/TRANSLATE_EFFORT/);
    // Measured too slow for a translation: only low, medium and high.
    for (const effort of ['xhigh', 'max']) {
      expect(() => loadConfig({ ...base, TRANSLATE_EFFORT: effort })).toThrow(/TRANSLATE_EFFORT/);
    }
  });

  it('takes the name of the installation from BRAND_NAME, Frostpact by default', () => {
    expect(loadConfig(base).brandName).toBe('Frostpact');
    expect(loadConfig({ ...base, BRAND_NAME: '' }).brandName).toBe('Frostpact');
    expect(loadConfig({ ...base, BRAND_NAME: ' Icefall ' }).brandName).toBe('Icefall');
    expect(loadConfig({ ...base, BRAND_NAME: 'x'.repeat(40) }).brandName).toBe('x'.repeat(40));
    expect(() => loadConfig({ ...base, BRAND_NAME: 'x'.repeat(41) })).toThrow(
      /BRAND_NAME: must be at most 40 characters/,
    );
    expect(() => loadConfig({ ...base, BRAND_NAME: '   ' })).toThrow(/BRAND_NAME: must not be blank/);
    expect(() => loadConfig({ ...base, BRAND_NAME: 'Ice\nFire' })).toThrow(
      /BRAND_NAME: must not contain control characters/,
    );
    expect(() => loadConfig({ ...base, BRAND_NAME: 'My Discord' })).toThrow(
      /BRAND_NAME: must not contain "discord" or "clyde"/,
    );
  });

  it('redeems gift codes only with the module and a sign key', () => {
    const on = { ...base, ENABLED_MODULES: 'structure,members,giftcodes' };
    expect(giftcodeRedeemOn(loadConfig(on))).toBe(false);
    expect(giftcodeRedeemOn(loadConfig({ ...on, GIFTCODE_SIGN_KEY: 'test-sign-key' }))).toBe(true);
    expect(
      giftcodeRedeemOn(
        loadConfig({ ...base, ENABLED_MODULES: 'structure,members', GIFTCODE_SIGN_KEY: 'test-sign-key' }),
      ),
    ).toBe(false);
  });
});

describe('loadConfig, portal module', () => {
  const portal = {
    ...base,
    ENABLED_MODULES: 'structure,members,admin,portal',
    DISCORD_CLIENT_SECRET: 'client-secret',
    ADMIN_PUBLIC_URL: 'https://admin.example.org',
    PORTAL_PUBLIC_URL: 'https://portal.example.org',
  };

  it('refuses a panel on the origin of the portal', () => {
    expect(() =>
      loadConfig({
        ...portal,
        ADMIN_PUBLIC_URL: 'https://example.org/panel',
        PORTAL_PUBLIC_URL: 'https://example.org',
      }),
    ).toThrow(
      /ADMIN_PUBLIC_URL: the panel needs an origin of its own, not the portal's \(PORTAL_PUBLIC_URL\)/,
    );
    expect(
      loadConfig({
        ...portal,
        ADMIN_PUBLIC_URL: 'https://admin.example.org',
        PORTAL_PUBLIC_URL: 'https://example.org',
      }).adminPublicUrl,
    ).toBe('https://admin.example.org');
    expect(
      loadConfig({
        ...portal,
        ADMIN_PUBLIC_URL: 'https://example.org/panel',
        PORTAL_PUBLIC_URL: 'https://portal.example.org',
      }).adminPublicUrl,
    ).toBe('https://example.org/panel');
  });

  it('needs the admin module, PORTAL_PUBLIC_URL and DISCORD_CLIENT_SECRET', () => {
    expect(() => loadConfig({ ...portal, ENABLED_MODULES: 'structure,members,portal' })).toThrow(
      /ENABLED_MODULES: The portal module needs the admin module: add admin to ENABLED_MODULES/,
    );
    expect(() => loadConfig({ ...portal, PORTAL_PUBLIC_URL: undefined })).toThrow(
      /PORTAL_PUBLIC_URL: is required with the portal module/,
    );
    expect(() => loadConfig({ ...portal, DISCORD_CLIENT_SECRET: undefined })).toThrow(
      /DISCORD_CLIENT_SECRET/,
    );
    expect(loadConfig(portal)).toMatchObject({
      portalPublicUrl: 'https://portal.example.org',
      portalPort: 8082,
      portalOpen: false,
    });
  });

  it('takes PORTAL_PUBLIC_URL only as an origin, https or local http', () => {
    const url = (v: string) => loadConfig({ ...base, PORTAL_PUBLIC_URL: v }).portalPublicUrl;
    expect(url('http://localhost:5173')).toBe('http://localhost:5173');
    for (const bad of [
      'https://portal.example.org/',
      'https://portal.example.org/portal',
      'http://portal.example.org',
      'portal.example.org',
    ]) {
      expect(() => url(bad), bad).toThrow(
        /PORTAL_PUBLIC_URL: must be an origin like https:\/\/portal\.example\.org/,
      );
    }
  });

  it('keeps the portal port apart from the webhooks and the panel', () => {
    expect(loadConfig({ ...portal, PORTAL_PORT: '9092' }).portalPort).toBe(9092);
    for (const port of ['8080', '8081']) {
      expect(() => loadConfig({ ...portal, PORTAL_PORT: port })).toThrow(
        /PORTAL_PORT: must differ from HTTP_PORT and ADMIN_PORT/,
      );
    }
  });

  it('reads PORTAL_OPEN as true or false, closed by default', () => {
    expect(loadConfig(portal).portalOpen).toBe(false);
    expect(loadConfig({ ...portal, PORTAL_OPEN: 'true' }).portalOpen).toBe(true);
    expect(loadConfig({ ...portal, PORTAL_OPEN: 'false' }).portalOpen).toBe(false);
    expect(() => loadConfig({ ...portal, PORTAL_OPEN: 'yes' })).toThrow(/PORTAL_OPEN/);
  });
});

describe('loadConfig, bridge module', () => {
  const bridge = {
    ...base,
    ENABLED_MODULES: 'structure,members,bridge',
    DISCORD_CLIENT_SECRET: 'client-secret',
  };

  it('needs the members module and DISCORD_CLIENT_SECRET', () => {
    expect(() => loadConfig({ ...bridge, ENABLED_MODULES: 'structure,bridge' })).toThrow(
      /ENABLED_MODULES: The bridge module needs the members module: add members to ENABLED_MODULES/,
    );
    expect(() => loadConfig({ ...bridge, DISCORD_CLIENT_SECRET: undefined })).toThrow(
      /DISCORD_CLIENT_SECRET: required when the bridge module is enabled/,
    );
    expect(loadConfig(bridge)).toMatchObject({
      portalMediaDir: '/var/cache/frostpact-media',
      portalMediaCacheMb: 2048,
    });
  });

  it('takes an absolute media folder and a cache of at least 64 MB', () => {
    expect(loadConfig({ ...bridge, PORTAL_MEDIA_DIR: '/tmp/frostpact-media' }).portalMediaDir).toBe(
      '/tmp/frostpact-media',
    );
    expect(() => loadConfig({ ...bridge, PORTAL_MEDIA_DIR: 'media' })).toThrow(/must be an absolute path/);
    expect(loadConfig({ ...bridge, PORTAL_MEDIA_CACHE_MB: '64' }).portalMediaCacheMb).toBe(64);
    expect(() => loadConfig({ ...bridge, PORTAL_MEDIA_CACHE_MB: '63' })).toThrow(/PORTAL_MEDIA_CACHE_MB/);
  });

  it('lets the portal run without the bridge', () => {
    expect(() =>
      loadConfig({
        ...bridge,
        ENABLED_MODULES: 'structure,members,admin,portal',
        ADMIN_PUBLIC_URL: 'https://admin.example.org',
        PORTAL_PUBLIC_URL: 'https://portal.example.org',
      }),
    ).not.toThrow();
  });
  describe('VAPID keys', () => {
    /**
     * The private key as pnpm vapid:generate writes it, always 32 bytes. getPrivateKey() drops the leading zero bytes of
     * the number, so about one random key in 256 would come out shorter and make these tests fail by chance.
     */
    const privateKey32 = (ecdh: ECDH): string => {
      const raw = ecdh.getPrivateKey();
      return Buffer.concat([Buffer.alloc(32 - raw.length), raw]).toString('base64url');
    };
    const pair = createECDH('prime256v1');
    pair.generateKeys();
    const pub = pair.getPublicKey().toString('base64url');
    const priv = privateKey32(pair);

    it('reads a private key that starts with a zero byte, written in full as 32 bytes', () => {
      // A non-zero first byte after the zero: 31 bytes, always a valid scalar of the curve.
      const scalar = Buffer.concat([Buffer.from([1]), randomBytes(30)]);
      const zero = createECDH('prime256v1');
      zero.setPrivateKey(Buffer.concat([Buffer.from([0]), scalar]));
      // getPrivateKey() drops the zero byte: the configuration wants the 32 bytes of pnpm vapid:generate.
      expect(zero.getPrivateKey()).toHaveLength(31);
      const zeroPub = zero.getPublicKey().toString('base64url');
      const zeroPriv = privateKey32(zero);
      expect(loadConfig({ ...base, VAPID_PUBLIC_KEY: zeroPub, VAPID_PRIVATE_KEY: zeroPriv }).vapid).toEqual({
        publicKey: zeroPub,
        privateKey: zeroPriv,
      });
    });
    it('reads a valid pair', () => {
      expect(loadConfig({ ...base, VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv }).vapid).toEqual({
        publicKey: pub,
        privateKey: priv,
      });
    });
    it('treats empty values as unset', () => {
      expect(loadConfig({ ...base, VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '' }).vapid).toBeNull();
    });
    it('wants both keys or none, naming the one that is missing', () => {
      expect(() => loadConfig({ ...base, VAPID_PUBLIC_KEY: pub })).toThrow(
        /VAPID_PRIVATE_KEY: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY go together/,
      );
      expect(() => loadConfig({ ...base, VAPID_PRIVATE_KEY: priv })).toThrow(
        /VAPID_PUBLIC_KEY: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY go together/,
      );
    });
    it('refuses two keys that are not a pair, naming only the variables', () => {
      const other = createECDH('prime256v1');
      other.generateKeys();
      const otherPriv = privateKey32(other);
      let message = '';
      try {
        loadConfig({ ...base, VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: otherPriv });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/VAPID_PRIVATE_KEY: does not match VAPID_PUBLIC_KEY/);
      expect(message).not.toContain(pub);
      expect(message).not.toContain(otherPriv);
    });
    it('refuses a malformed key without echoing its value', () => {
      const short = Buffer.concat([Buffer.from([4]), Buffer.alloc(63, 7)]).toString('base64url');
      const noPoint = Buffer.concat([Buffer.from([3]), Buffer.alloc(64, 7)]).toString('base64url');
      const shortPriv = Buffer.alloc(31, 9).toString('base64url');
      for (const env of [
        { VAPID_PUBLIC_KEY: short, VAPID_PRIVATE_KEY: priv },
        { VAPID_PUBLIC_KEY: noPoint, VAPID_PRIVATE_KEY: priv },
        { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: shortPriv },
      ]) {
        let message = '';
        try {
          loadConfig({ ...base, ...env });
        } catch (e) {
          message = (e as Error).message;
        }
        expect(message).toMatch(/vapid:generate/);
        for (const value of Object.values(env)) expect(message).not.toContain(value);
      }
    });
  });
});

describe('platform mode', () => {
  const { publicKey } = testPlatformKeys();
  const platform = { ...base, PLATFORM_PUBLIC_KEY: publicKey, PLATFORM_URL: 'https://platform.example.org' };

  /** The public keys of the platform of a configuration, back in the form of PLATFORM_PUBLIC_KEY. */
  const keysOf = (config: ReturnType<typeof loadConfig>) =>
    config.platform?.publicKeys.map((k) => k.export({ format: 'jwk' }).x);

  it('takes the key and the address of the platform', () => {
    const config = loadConfig(platform);
    expect(config.platform?.url).toBe('https://platform.example.org');
    expect(keysOf(config)).toEqual([publicKey]);
  });

  it('takes two keys separated by a comma, the current one and the next, for a rotation', () => {
    const next = testPlatformKeys().publicKey;
    expect(keysOf(loadConfig({ ...platform, PLATFORM_PUBLIC_KEY: `${publicKey},${next}` }))).toEqual([
      publicKey,
      next,
    ]);
  });

  it('refuses three keys, an empty one, and an invalid one of two, without quoting any', () => {
    const [a, b, c] = [publicKey, testPlatformKeys().publicKey, testPlatformKeys().publicKey];
    const bad = Buffer.alloc(31, 1).toString('base64url');
    for (const value of [`${a},${b},${c}`, `${a},`, `,${a}`, `${a},${bad}`, `${bad},${a}`]) {
      let message = '';
      try {
        loadConfig({ ...platform, PLATFORM_PUBLIC_KEY: value });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message, value).toContain(
        'PLATFORM_PUBLIC_KEY: must be one or two Ed25519 public keys (32 bytes in base64url) separated by a comma',
      );
      for (const part of [a, b, c, bad]) expect(message, value).not.toContain(part);
    }
  });

  it('is off without both variables', () => {
    expect(loadConfig(base).platform).toBeNull();
    expect(loadConfig({ ...base, PLATFORM_PUBLIC_KEY: '', PLATFORM_URL: '' }).platform).toBeNull();
  });

  it('needs both variables or neither', () => {
    expect(() => loadConfig({ ...base, PLATFORM_PUBLIC_KEY: publicKey })).toThrow(
      /PLATFORM_URL: is required with PLATFORM_PUBLIC_KEY/,
    );
    expect(() => loadConfig({ ...base, PLATFORM_URL: 'https://platform.example.org' })).toThrow(
      /PLATFORM_PUBLIC_KEY: is required with PLATFORM_URL/,
    );
  });

  describe('PLATFORM_TOKEN', () => {
    const token = 'tok_0123456789abcdefSECRET';

    it('goes inside the platform value', () => {
      expect(loadConfig({ ...platform, PLATFORM_TOKEN: token }).platform?.token).toBe(token);
    });

    it('is absent without it, or when empty', () => {
      expect(loadConfig(platform).platform?.token).toBeUndefined();
      expect(loadConfig({ ...platform, PLATFORM_TOKEN: '' }).platform?.token).toBeUndefined();
      expect(loadConfig({ ...base, PLATFORM_TOKEN: '' }).platform).toBeNull();
    });

    it('needs PLATFORM_URL', () => {
      expect(() => loadConfig({ ...base, PLATFORM_TOKEN: token })).toThrow(
        /PLATFORM_TOKEN: needs PLATFORM_URL/,
      );
      expect(() => loadConfig({ ...base, PLATFORM_PUBLIC_KEY: publicKey, PLATFORM_TOKEN: token })).toThrow(
        /PLATFORM_TOKEN: needs PLATFORM_URL/,
      );
    });

    it('refuses a short token, and no error ever contains the token', () => {
      const short = 'SHORTSECRET12';
      const cases: Record<string, string>[] = [
        { ...platform, PLATFORM_TOKEN: short },
        { ...base, PLATFORM_TOKEN: token },
        { ...base, PLATFORM_URL: 'https://platform.example.org', PLATFORM_TOKEN: token },
        { ...platform, PLATFORM_PUBLIC_KEY: 'nope', PLATFORM_TOKEN: token },
      ];
      for (const env of cases) {
        let message = '';
        try {
          loadConfig(env);
        } catch (err) {
          message = (err as Error).message;
        }
        expect(message).toContain('Invalid configuration');
        expect(message).not.toContain(env.PLATFORM_TOKEN as string);
      }
    });
  });

  it('refuses a key that is not an Ed25519 public key in base64url', () => {
    const short = Buffer.alloc(31, 1).toString('base64url');
    expect(() => loadConfig({ ...platform, PLATFORM_PUBLIC_KEY: short })).toThrow(/PLATFORM_PUBLIC_KEY/);
    expect(() => loadConfig({ ...platform, PLATFORM_PUBLIC_KEY: `${publicKey}+/=` })).toThrow(
      /PLATFORM_PUBLIC_KEY/,
    );
  });

  it('takes PLATFORM_URL only as an origin, https or local http', () => {
    expect(loadConfig({ ...platform, PLATFORM_URL: 'http://localhost:8190' }).platform?.url).toBe(
      'http://localhost:8190',
    );
    for (const v of [
      'http://platform.example.org',
      'https://platform.example.org/app',
      'platform.example.org',
    ]) {
      expect(() => loadConfig({ ...platform, PLATFORM_URL: v })).toThrow(
        'PLATFORM_URL: must be an origin like https://platform.example.org (http only for localhost)',
      );
    }
  });
});
