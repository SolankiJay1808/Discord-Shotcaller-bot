import type {
  DiscordRoleMapping,
  EffectivePermissions,
  PublicUser,
  RelaySettings,
} from '../types.js';

export function computeEffectivePermissions(
  user: PublicUser,
  mappings: DiscordRoleMapping[],
  settings: RelaySettings,
): EffectivePermissions {
  if (user.role === 'SUPER_ADMIN') {
    return {
      canOperateBots: true,
      canEditBotDisplayNames: true,
      canControlRelay: true,
      canTransmitVoice: true,
      canPauseOwnTransmission: true,
      canRequestHandover: true,
      canApproveHandover: true,
      canAssignChannels: true,
      canManageUsers: true,
      canManageSettings: true,
      canManageRoleMappings: true,
      canManageSecrets: true,
      canViewLogs: true,
      effectiveGroups: ['SUPER_ADMIN'],
    };
  }

  const groups = new Set<string>();

  // Base local/application role
  if (user.role !== 'VIEWER') {
    groups.add(user.role);
  }

  // Union with Discord role mappings when verified for configured guild
  const guildMatches =
    !settings.configuredGuildId || user.discordGuildId === settings.configuredGuildId;
  const verificationPassed =
    !settings.requireDiscordRoleVerification || user.guildMemberVerified;

  if (user.authSource === 'discord_oauth') {
    // For Discord OAuth users, only apply Discord role mappings when guild verification passes
    if (guildMatches && verificationPassed) {
      for (const mapping of mappings) {
        if (!mapping.enabled) continue;
        if (settings.configuredGuildId && mapping.guildId !== settings.configuredGuildId) continue;
        if (user.discordRoleIds.includes(mapping.roleId)) {
          groups.add(mapping.accessGroup);
        }
      }
    } else if (settings.requireDiscordRoleVerification && !user.guildMemberVerified) {
      // Unverified Discord OAuth user drops to read-only Viewer
      groups.clear();
    }
  } else if (guildMatches && verificationPassed && user.discordRoleIds.length > 0) {
    // Local user linked with verified Discord roles also receives mapped union
    for (const mapping of mappings) {
      if (!mapping.enabled) continue;
      if (settings.configuredGuildId && mapping.guildId !== settings.configuredGuildId) continue;
      if (user.discordRoleIds.includes(mapping.roleId)) {
        groups.add(mapping.accessGroup);
      }
    }
  }

  const isBotOperator = groups.has('BOT_OPERATOR');
  const isShotcaller = groups.has('SHOTCALLER');
  const isAssistant = groups.has('ASSISTANT_SHOTCALLER') && settings.allowAssistantShotcaller;

  const canTransmitVoice =
    isShotcaller ||
    (isAssistant && user.assistantHandoverAuthorized) ||
    (isBotOperator && settings.allowOperatorVoiceTransmission);

  const canPauseOwnTransmission =
    isShotcaller || (isAssistant && user.assistantHandoverAuthorized);

  const canApproveHandover =
    isShotcaller && settings.handoverPolicy === 'super_admin_or_shotcaller_approval';

  const effectiveGroups = Array.from(groups);
  if (effectiveGroups.length === 0) {
    effectiveGroups.push('VIEWER');
  }

  return {
    canOperateBots: isBotOperator,
    canEditBotDisplayNames: isBotOperator && user.canEditBotNames,
    canControlRelay: isBotOperator,
    canTransmitVoice,
    canPauseOwnTransmission,
    canRequestHandover: isAssistant,
    canApproveHandover,
    canAssignChannels: isBotOperator,
    canManageUsers: false,
    canManageSettings: false,
    canManageRoleMappings: false,
    canManageSecrets: false,
    canViewLogs: true,
    effectiveGroups,
  };
}
