import { MezonClient } from 'mezon-sdk';
import { config } from './config';

async function main() {
  console.log('[Check] Connecting to Mezon...', {
    botId: config.mezonBotId,
    host: config.mezonHost,
    port: config.mezonPort,
    useSSL: config.mezonUseSSL,
  });

  const client = new MezonClient({
    botId: config.mezonBotId,
    token: config.mezonBotToken,
    host: config.mezonHost,
    port: config.mezonPort,
    useSSL: config.mezonUseSSL,
  });

  await client.login();
  console.log('[Check] LOGIN OK! botId =', client.clientId);
  const clanIds = Array.from(client.clans.values()).map((c) => `${c.id} (${c.name})`);
  console.log('[Check] Joined clans:', clanIds);

  const uniqueChannels = new Set<string>();
  for (const [src, tgts] of config.channelRoutes.entries()) {
    console.log(`[Check] Route: ${src} -> [${tgts.join(', ')}]`);
    uniqueChannels.add(src);
    for (const t of tgts) uniqueChannels.add(t);
  }

  for (const chId of uniqueChannels) {
    try {
      const ch = await client.channels.fetch(chId);
      console.log(`[Check] Channel ${chId}: OK ->`, (ch as { name?: string })?.name || '(loaded)');
    } catch (err) {
      console.log(`[Check] Channel ${chId}: ERROR ->`, err instanceof Error ? err.message : err);
    }
  }

  try {
    const res = await fetch(`${config.saelApiUrl}/health`, { signal: AbortSignal.timeout(10_000) });
    console.log(`[Check] SAEL API (${config.saelApiUrl}/health): HTTP ${res.status}`, await res.text());
  } catch (err) {
    console.log(`[Check] SAEL API ERROR:`, err instanceof Error ? err.message : err);
  }

  process.exit(0);
}

main().catch((err) => {
  console.error('[Check] FAILED:', err);
  process.exit(1);
});
