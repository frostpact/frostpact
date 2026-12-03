import { describe, expect, it } from 'vitest';
import { bridgeStrings, webhookName } from '../../src/modules/bridge/strings.ts';
import type { PortalLanguage } from '../../src/modules/portal/api/types.ts';
import { icsCalendar, icsFileName } from '../../src/modules/portal/calendar/ics.ts';
import { serverText } from '../../src/modules/portal/i18n/index.ts';

/**
 * The texts of the server with the name of the installation: the default is Frostpact, any other
 * name is filled in as given.
 */
describe('the server texts with the name of the installation', () => {
  it('names the calendar in the nine languages', () => {
    const texts: Record<string, Record<PortalLanguage, [string, string]>> = {
      Icefall: {
        en: ['Icefall events', 'Icefall events · ABC'],
        ru: ['События Icefall', 'События Icefall · ABC'],
        tr: ['Icefall etkinlikleri', 'Icefall etkinlikleri · ABC'],
        'zh-CN': ['Icefall 活动', 'Icefall 活动 · ABC'],
        de: ['Icefall-Events', 'Icefall-Events · ABC'],
        fr: ['Événements Icefall', 'Événements Icefall · ABC'],
        es: ['Eventos de Icefall', 'Eventos de Icefall · ABC'],
        'pt-BR': ['Eventos Icefall', 'Eventos Icefall · ABC'],
        it: ['Eventi Icefall', 'Eventi Icefall · ABC'],
      },
      Frostpact: {
        en: ['Frostpact events', 'Frostpact events · ABC'],
        ru: ['События Frostpact', 'События Frostpact · ABC'],
        tr: ['Frostpact etkinlikleri', 'Frostpact etkinlikleri · ABC'],
        'zh-CN': ['Frostpact 活动', 'Frostpact 活动 · ABC'],
        de: ['Frostpact-Events', 'Frostpact-Events · ABC'],
        fr: ['Événements Frostpact', 'Événements Frostpact · ABC'],
        es: ['Eventos de Frostpact', 'Eventos de Frostpact · ABC'],
        'pt-BR': ['Eventos Frostpact', 'Eventos Frostpact · ABC'],
        it: ['Eventi Frostpact', 'Eventi Frostpact · ABC'],
      },
    };
    for (const [brand, byLanguage] of Object.entries(texts)) {
      for (const [lang, [name, withAlliance]] of Object.entries(byLanguage) as [
        PortalLanguage,
        [string, string],
      ][]) {
        expect(serverText(lang, 'ics.name', { brand }), `${brand} ${lang}`).toBe(name);
        expect(serverText(lang, 'ics.nameAlliance', { brand, alliance: 'ABC' }), `${brand} ${lang}`).toBe(
          withAlliance,
        );
      }
    }
  });

  it('writes the name in the PRODID and in the name of the calendar file', () => {
    const prodid = (brand: string) =>
      icsCalendar({ brand, name: 'n', stamp: new Date('2026-12-01T00:00:00Z'), events: [] }).split('\r\n')[2];
    expect(prodid('Frostpact')).toBe('PRODID:-//Frostpact//Portal//EN');
    expect(prodid('Ice; Fire, Co')).toBe('PRODID:-//Ice\\; Fire\\, Co//Portal//EN');
    expect(icsFileName('Frostpact')).toBe('frostpact.ics');
    expect(icsFileName('Ice & Fire 2')).toBe('ice-fire-2.ics');
    expect(icsFileName('Лёд')).toBe('calendar.ics');
    expect(icsFileName('--')).toBe('calendar.ics');
  });

  it('names the webhooks of the chat and the notes about them', () => {
    expect(webhookName('Frostpact')).toBe('Frostpact Portal');
    expect(webhookName('Icefall')).toBe('Icefall Portal');
    expect(bridgeStrings.webhookNotDeleted('Icefall')).toBe(
      'The webhook "Icefall Portal" could not be deleted: delete it in the settings of the channel.',
    );
    expect(bridgeStrings.webhookLeft('Icefall', '500', '900')).toBe(
      '⚠️ A webhook "Icefall Portal" (900) could not be deleted in <#500>: delete it by hand in the settings of the channel, or it counts toward the 15 webhooks the channel can have.',
    );
    expect(bridgeStrings.webhookLeft('Frostpact', '500', '900')).toBe(
      '⚠️ A webhook "Frostpact Portal" (900) could not be deleted in <#500>: delete it by hand in the settings of the channel, or it counts toward the 15 webhooks the channel can have.',
    );
    expect(bridgeStrings.webhookNotDeleted('Frostpact')).toBe(
      'The webhook "Frostpact Portal" could not be deleted: delete it in the settings of the channel.',
    );
  });
});
