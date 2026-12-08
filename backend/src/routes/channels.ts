import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { Router } from 'express';
import { z } from 'zod';
import {
  type AuthenticatedRequest,
  permissions,
  requireAuth,
  requirePermission,
} from '../auth/rbac.js';
import type { BotManager } from '../botManager/BotManager.js';
import { config } from '../config.js';
import type { AppDatabase } from '../db/sqlite.js';
import type { RealtimeGateway } from '../ws/gateway.js';

const assignChannelSchema = z.object({
  botId: z.string().min(1),
  guildId: z.string().trim().min(1).max(32),
  guildName: z.string().trim().min(1).max(64),
  channelId: z.string().trim().min(1).max(32),
  channelName: z.string().trim().min(1).max(64),
});

export interface DiscoveredChannelInfo {
  guildId: string;
  guildName: string;
  channelId: string;
  channelName: string;
  channelType: 'voice' | 'stage';
  permissionsVerified: boolean;
  canView: boolean;
  canConnect: boolean;
  canSpeak: boolean;
  sourceBotId?: string;
}

export function createChannelsRouter(
  db: AppDatabase,
  gateway: RealtimeGateway,
  botManager: BotManager,
): Router {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/', (_req, res) => {
    res.json({ channels: db.listChannels() });
  });

  router.get(
    '/discover',
    requirePermission(
      db,
      permissions.canAssignChannels,
      'Only Super Admins and Bot Operators can discover Discord voice channels.',
    ),
    async (_req, res) => {
      const guildsMap = new Map<string, { guildId: string; guildName: string }>();
      const discovered: DiscoveredChannelInfo[] = [];
      const seenChannelKeys = new Set<string>();

      // 1. Inspect any live online discord.js BotManager clients
      for (const bot of db.listBots()) {
        const rawClient = botManager.getActiveClient(bot.id)?.getRawClient?.();
        if (!rawClient || !rawClient.isReady()) continue;

        for (const guild of rawClient.guilds.cache.values()) {
          guildsMap.set(guild.id, { guildId: guild.id, guildName: guild.name });
          try {
            const me = await guild.members.fetchMe();
            const channels = await guild.channels.fetch();
            for (const ch of channels.values()) {
              if (!ch || !ch.isVoiceBased()) continue;
              const key = `${guild.id}:${ch.id}`;
              if (seenChannelKeys.has(key)) continue;
              seenChannelKeys.add(key);

              const perms = ch.permissionsFor(me);
              discovered.push({
                guildId: guild.id,
                guildName: guild.name,
                channelId: ch.id,
                channelName: ch.name,
                channelType: ch.type === ChannelType.GuildStageVoice ? 'stage' : 'voice',
                permissionsVerified: true,
                canView: Boolean(perms?.has(PermissionFlagsBits.ViewChannel)),
                canConnect: Boolean(perms?.has(PermissionFlagsBits.Connect)),
                canSpeak: Boolean(perms?.has(PermissionFlagsBits.Speak)),
                sourceBotId: bot.id,
              });
            }
          } catch {
            // Skip inaccessible guild
          }
        }
      }

      // 2. Fallback: query configuredGuildId with Guild Lookup Bot Token via Discord REST v10
      const settings = db.getSettings();
      const secrets = db.getOAuthRuntimeSecrets();
      if (discovered.length === 0 && settings.configuredGuildId && secrets.guildBotToken) {
        try {
          const guildRes = await fetch(
            `${config.discordApiBase}/guilds/${encodeURIComponent(settings.configuredGuildId)}`,
            { headers: { Authorization: `Bot ${secrets.guildBotToken}` } },
          );
          const chRes = await fetch(
            `${config.discordApiBase}/guilds/${encodeURIComponent(settings.configuredGuildId)}/channels`,
            { headers: { Authorization: `Bot ${secrets.guildBotToken}` } },
          );
          if (guildRes.ok && chRes.ok) {
            const guildJson = (await guildRes.json()) as { id: string; name: string };
            const chList = (await chRes.json()) as Array<{
              id: string;
              name: string;
              type: number;
            }>;
            guildsMap.set(guildJson.id, { guildId: guildJson.id, guildName: guildJson.name });
            for (const ch of chList) {
              // 2 = GUILD_VOICE, 13 = GUILD_STAGE_VOICE
              if (ch.type !== 2 && ch.type !== 13) continue;
              discovered.push({
                guildId: guildJson.id,
                guildName: guildJson.name,
                channelId: ch.id,
                channelName: ch.name,
                channelType: ch.type === 13 ? 'stage' : 'voice',
                permissionsVerified: false,
                canView: true,
                canConnect: true,
                canSpeak: true,
              });
            }
          }
        } catch {
          // Ignore network error and report liveAvailable=false
        }
      }

      res.json({
        liveAvailable: discovered.length > 0,
        guilds: Array.from(guildsMap.values()),
        channels: discovered,
        message:
          discovered.length > 0
            ? `Retrieved ${discovered.length} Discord voice channel(s) across ${guildsMap.size} server(s).`
            : 'No online Discord bots or Guild Lookup Bot Token returned voice channels. Start bots or configure a Guild Lookup Token first.',
      });
    },
  );

  router.put(
    '/assignment',
    requirePermission(
      db,
      permissions.canAssignChannels,
      'Only Super Admins and Bot Operators can assign channels.',
    ),
    async (req: AuthenticatedRequest, res) => {
      const parsed = assignChannelSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: parsed.error.issues[0]?.message ?? 'Invalid channel assignment.',
        });
        return;
      }

      const targetBot = db.getBotById(parsed.data.botId);
      if (!targetBot) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Target bot not found.' });
        return;
      }

      const settings = db.getSettings();

      // Prevent accidental duplicate destination assignments for Speaker Bots
      if (targetBot.botRole === 'speaker' && !settings.allowDuplicateDestinations) {
        const dup = db.findDuplicateDestinationBot(parsed.data.channelId, targetBot.id);
        if (dup) {
          res.status(409).json({
            error: 'DUPLICATE_DESTINATION_CHANNEL',
            message: `Channel #${parsed.data.channelName} (${parsed.data.channelId}) is already assigned to "${dup.displayName}" (${dup.id}). Duplicate destination channels are blocked.`,
          });
          return;
        }
      }

      // If this bot has an online Discord client in that guild, validate ViewChannel, Connect & Speak before saving!
      const rawClient = botManager.getActiveClient(targetBot.id)?.getRawClient?.();
      if (rawClient && rawClient.isReady()) {
        try {
          const guild = await rawClient.guilds.fetch(parsed.data.guildId);
          const channel = await guild.channels.fetch(parsed.data.channelId);
          if (!channel || !channel.isVoiceBased()) {
            res.status(400).json({
              error: 'INVALID_VOICE_CHANNEL',
              message: `Channel ${parsed.data.channelId} is not a valid Discord voice channel.`,
            });
            return;
          }
          const me = await guild.members.fetchMe();
          const perms = channel.permissionsFor(me);
          const canView = Boolean(perms?.has(PermissionFlagsBits.ViewChannel));
          const canConnect = Boolean(perms?.has(PermissionFlagsBits.Connect));
          const canSpeak = Boolean(perms?.has(PermissionFlagsBits.Speak));

          if (!canView || !canConnect || (targetBot.botRole === 'speaker' && !canSpeak)) {
            res.status(403).json({
              error: 'MISSING_DISCORD_CHANNEL_PERMISSIONS',
              message: `Bot "${targetBot.displayName}" lacks required Discord permissions on #${channel.name} (ViewChannel=${canView}, Connect=${canConnect}, Speak=${canSpeak}).`,
            });
            return;
          }
        } catch (err) {
          res.status(400).json({
            error: 'DISCORD_CHANNEL_VALIDATION_FAILED',
            message:
              err instanceof Error
                ? err.message
                : 'Failed verifying bot permissions in target Discord guild/channel.',
          });
          return;
        }
      }

      const updated = db.updateBotConfig(parsed.data.botId, {
        assignedGuildId: parsed.data.guildId,
        assignedGuildName: parsed.data.guildName,
        assignedChannelId: parsed.data.channelId,
        assignedChannelName: parsed.data.channelName,
      })!;

      if (updated.botRole === 'shotcaller') {
        const updatedSettings = db.updateSettings({
          activeSourceChannelId: parsed.data.channelId,
        });
        gateway.broadcast('settings:updated', updatedSettings);
      }

      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'CHANNEL_ASSIGNMENT_UPDATED',
        target: updated.id,
        status: 'success',
        message: `Assigned "${updated.displayName}" to ${parsed.data.guildName} / #${parsed.data.channelName}.`,
        isDemo: updated.isDemo,
      });
      gateway.broadcast('bot:updated', updated);
      gateway.broadcast('log:created', log);

      res.json({ bot: updated });
    },
  );

  return router;
}
