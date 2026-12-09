export const NFT_TEMPLATE_KINDS = [
  'collectible_pfp',
  'event_ticket',
  'membership_pass',
  'gaming_asset',
  'soulbound_badge',
  'custom',
] as const;

export type NftTemplateKind = (typeof NFT_TEMPLATE_KINDS)[number];

export type NftDeploymentMode = 'dedicated_contract' | 'shared_fast';

export type CustomFieldMoveType = 'string' | 'u64' | 'bool' | 'address';

export interface NftCustomFieldSpec {
  name: string;
  type: CustomFieldMoveType;
  label?: string;
  defaultValue?: string | number | boolean;
  mutable?: boolean;
  includeInDisplay?: boolean;
}

export interface NftTemplateActionSpec {
  action: string;
  moveFunction: string;
  description: string;
  requiresAdminCap: boolean;
  worksInKiosk: boolean;
  params: Array<{
    name: string;
    type: 'string' | 'u64' | 'bool' | 'address' | 'map';
    required: boolean;
    description: string;
  }>;
}

export type NftMintAccessDefault = 'community' | 'private' | 'policy_gated';

export interface NftTemplateDescriptor {
  kind: NftTemplateKind;
  title: string;
  tagline: string;
  description: string;
  defaultStructSuffix: string;
  defaultTransferable: boolean;
  defaultLockInKiosk: boolean;
  defaultMutableMetadata: boolean;
  defaultRoyaltyBps: number;
  defaultMintAccess: NftMintAccessDefault;
  builtInFields: ReadonlyArray<NftCustomFieldSpec>;
  supportedActions: ReadonlyArray<NftTemplateActionSpec>;
  emittedEvents: ReadonlyArray<string>;
}

const COMMON_CUSTOM_ACTIONS: NftTemplateActionSpec[] = [
  {
    action: 'emit_custom_event',
    moveFunction: 'emit_custom_event',
    description: 'Emits a typed on-chain domain event tied to this NFT (works in-place inside Kiosk).',
    requiresAdminCap: false,
    worksInKiosk: true,
    params: [
      { name: 'eventKind', type: 'string', required: true, description: 'Custom event tag (e.g., "VIP_CHECKIN", "QUEST_COMPLETE")' },
      { name: 'payload', type: 'string', required: true, description: 'Structured JSON or text event payload' },
    ],
  },
];

export const NFT_TEMPLATE_CATALOG: Record<NftTemplateKind, NftTemplateDescriptor> = {
  collectible_pfp: {
    kind: 'collectible_pfp',
    title: 'Collectible / Art / PFP',
    tagline: 'Dynamic art, PFP collections & composable collectibles with Kiosk royalties',
    description:
      'Dedicated Sui Move 2024 collection contract with Sui Display V2, TransferPolicy royalties, Kiosk lock enforcement, mutable traits, composable DOF accessories, and irreversible metadata freeze.',
    defaultStructSuffix: 'Nft',
    defaultTransferable: true,
    defaultLockInKiosk: true,
    defaultMutableMetadata: true,
    defaultRoyaltyBps: 500,
    defaultMintAccess: 'community',
    builtInFields: [],
    supportedActions: [...COMMON_CUSTOM_ACTIONS],
    emittedEvents: [
      'CollectionCreatedEvent',
      'NftMintedEvent',
      'NftMutatedEvent',
      'NftAccessoryEvent',
      'NftBurnedEvent',
      'CustomDomainEvent',
    ],
  },

  event_ticket: {
    kind: 'event_ticket',
    title: 'Event / Concert / Conference Ticket',
    tagline: 'On-chain verifiable tickets with venue, date, seat assignment, check-in & redemption',
    description:
      'Dedicated Move 2024 Event Ticket contract with venue, event date, seat section/number, check-in state, redemption timestamp, optional resale price cap, and Kiosk royalty enforcement.',
    defaultStructSuffix: 'Ticket',
    defaultTransferable: true,
    defaultLockInKiosk: true,
    defaultMutableMetadata: true,
    defaultRoyaltyBps: 500,
    defaultMintAccess: 'community',
    builtInFields: [
      { name: 'event_name', type: 'string', label: 'Event', defaultValue: '', mutable: false, includeInDisplay: true },
      { name: 'venue', type: 'string', label: 'Venue', defaultValue: 'TBD', mutable: true, includeInDisplay: true },
      { name: 'event_date_ms', type: 'u64', label: 'Event Date (ms)', defaultValue: 0, mutable: true, includeInDisplay: true },
      { name: 'seat_section', type: 'string', label: 'Section', defaultValue: 'GA', mutable: true, includeInDisplay: true },
      { name: 'seat_number', type: 'string', label: 'Seat', defaultValue: '0', mutable: true, includeInDisplay: true },
      { name: 'checked_in', type: 'bool', label: 'Checked In', defaultValue: false, mutable: true, includeInDisplay: true },
      { name: 'redeemed_at_ms', type: 'u64', label: 'Redeemed At', defaultValue: 0, mutable: true, includeInDisplay: false },
      { name: 'max_resale_mist', type: 'u64', label: 'Max Resale (MIST)', defaultValue: 0, mutable: true, includeInDisplay: false },
    ],
    supportedActions: [
      {
        action: 'check_in_ticket',
        moveFunction: 'check_in_ticket',
        description: 'Marks an event ticket as checked-in on-chain (prevents double check-in, works inside Kiosk).',
        requiresAdminCap: true,
        worksInKiosk: true,
        params: [
          { name: 'timestampMs', type: 'u64', required: false, description: 'Check-in timestamp in ms (defaults to now)' },
        ],
      },
      {
        action: 'redeem_ticket',
        moveFunction: 'redeem_ticket',
        description: 'Marks a ticket as redeemed/consumed on-chain with timestamp and emits TicketRedeemedEvent.',
        requiresAdminCap: true,
        worksInKiosk: true,
        params: [
          { name: 'timestampMs', type: 'u64', required: false, description: 'Redemption timestamp in ms (defaults to now)' },
        ],
      },
      {
        action: 'update_seat',
        moveFunction: 'update_seat',
        description: 'Reassigns or upgrades a ticket seat section and seat number on-chain.',
        requiresAdminCap: true,
        worksInKiosk: true,
        params: [
          { name: 'seatSection', type: 'string', required: true, description: 'New seat section (e.g. "VIP-A")' },
          { name: 'seatNumber', type: 'string', required: true, description: 'New seat number (e.g. "14")' },
        ],
      },
      ...COMMON_CUSTOM_ACTIONS,
    ],
    emittedEvents: [
      'CollectionCreatedEvent',
      'NftMintedEvent',
      'TicketCheckedInEvent',
      'TicketRedeemedEvent',
      'SeatUpdatedEvent',
      'CustomDomainEvent',
    ],
  },

  membership_pass: {
    kind: 'membership_pass',
    title: 'VIP Membership / Access Pass',
    tagline: 'Renewable subscription passes with tiers, expiry timestamps, loyalty points & perks',
    description:
      'Dedicated Move 2024 Membership Pass contract supporting on-chain expiry renewal, tier upgrades, loyalty point awards, active/paused status, and secondary-market Kiosk royalties.',
    defaultStructSuffix: 'Pass',
    defaultTransferable: true,
    defaultLockInKiosk: true,
    defaultMutableMetadata: true,
    defaultRoyaltyBps: 500,
    defaultMintAccess: 'private',
    builtInFields: [
      { name: 'membership_tier', type: 'string', label: 'Membership Tier', defaultValue: 'Member', mutable: true, includeInDisplay: true },
      { name: 'expires_at_ms', type: 'u64', label: 'Expires At (ms)', defaultValue: 0, mutable: true, includeInDisplay: true },
      { name: 'points', type: 'u64', label: 'Points', defaultValue: 0, mutable: true, includeInDisplay: true },
      { name: 'active', type: 'bool', label: 'Active', defaultValue: true, mutable: true, includeInDisplay: true },
      { name: 'perks', type: 'string', label: 'Perks', defaultValue: 'Standard Access', mutable: true, includeInDisplay: true },
    ],
    supportedActions: [
      {
        action: 'renew_pass',
        moveFunction: 'renew_pass',
        description: 'Extends membership expiry timestamp on-chain and reactivates the pass.',
        requiresAdminCap: true,
        worksInKiosk: true,
        params: [
          { name: 'newExpiresAtMs', type: 'u64', required: true, description: 'New expiration timestamp in epoch milliseconds' },
        ],
      },
      {
        action: 'upgrade_tier',
        moveFunction: 'upgrade_tier',
        description: 'Upgrades membership tier & perks on-chain.',
        requiresAdminCap: true,
        worksInKiosk: true,
        params: [
          { name: 'newTier', type: 'string', required: true, description: 'New membership tier (e.g. "Platinum", "Founder")' },
          { name: 'newPerks', type: 'string', required: false, description: 'Updated perks description' },
        ],
      },
      {
        action: 'award_points',
        moveFunction: 'award_points',
        description: 'Adds loyalty points to a membership pass on-chain.',
        requiresAdminCap: true,
        worksInKiosk: true,
        params: [
          { name: 'pointsDelta', type: 'u64', required: true, description: 'Positive integer points to award' },
        ],
      },
      {
        action: 'set_pass_active',
        moveFunction: 'set_pass_active',
        description: 'Activates or suspends a membership pass on-chain.',
        requiresAdminCap: true,
        worksInKiosk: true,
        params: [
          { name: 'active', type: 'bool', required: true, description: 'true to activate, false to suspend' },
        ],
      },
      ...COMMON_CUSTOM_ACTIONS,
    ],
    emittedEvents: [
      'CollectionCreatedEvent',
      'NftMintedEvent',
      'PassRenewedEvent',
      'PassUpgradedEvent',
      'PointsAwardedEvent',
      'PassStatusChangedEvent',
      'CustomDomainEvent',
    ],
  },

  gaming_asset: {
    kind: 'gaming_asset',
    title: 'Composable Gaming Asset / Character',
    tagline: 'Levelable on-chain items/characters with XP, combat power, rarity & DOF equipment slots',
    description:
      'Dedicated Move 2024 Gaming Asset contract with level/XP progression, power stats, class/rarity metadata, Dynamic Object Field accessory slots, and Kiosk trading royalties.',
    defaultStructSuffix: 'Asset',
    defaultTransferable: true,
    defaultLockInKiosk: true,
    defaultMutableMetadata: true,
    defaultRoyaltyBps: 500,
    defaultMintAccess: 'community',
    builtInFields: [
      { name: 'level', type: 'u64', label: 'Level', defaultValue: 1, mutable: true, includeInDisplay: true },
      { name: 'xp', type: 'u64', label: 'XP', defaultValue: 0, mutable: true, includeInDisplay: true },
      { name: 'power', type: 'u64', label: 'Power', defaultValue: 100, mutable: true, includeInDisplay: true },
      { name: 'rarity', type: 'string', label: 'Rarity', defaultValue: 'Common', mutable: true, includeInDisplay: true },
      { name: 'class_name', type: 'string', label: 'Class', defaultValue: 'Adventurer', mutable: true, includeInDisplay: true },
    ],
    supportedActions: [
      {
        action: 'level_up',
        moveFunction: 'level_up',
        description: 'Levels up a gaming asset and increases power on-chain (works in-place inside Kiosk).',
        requiresAdminCap: false,
        worksInKiosk: true,
        params: [
          { name: 'levelsGained', type: 'u64', required: false, description: 'Levels to gain (default 1)' },
          { name: 'powerGain', type: 'u64', required: false, description: 'Combat power bonus (default 15)' },
        ],
      },
      {
        action: 'grant_xp',
        moveFunction: 'grant_xp',
        description: 'Awards XP to a gaming asset on-chain.',
        requiresAdminCap: false,
        worksInKiosk: true,
        params: [
          { name: 'xpAmount', type: 'u64', required: true, description: 'XP amount to add' },
        ],
      },
      {
        action: 'update_combat_stats',
        moveFunction: 'update_combat_stats',
        description: 'Updates power, rarity, and class on-chain.',
        requiresAdminCap: false,
        worksInKiosk: true,
        params: [
          { name: 'power', type: 'u64', required: true, description: 'New power value' },
          { name: 'rarity', type: 'string', required: false, description: 'Updated rarity label' },
          { name: 'className', type: 'string', required: false, description: 'Updated class label' },
        ],
      },
      ...COMMON_CUSTOM_ACTIONS,
    ],
    emittedEvents: [
      'CollectionCreatedEvent',
      'NftMintedEvent',
      'AssetLeveledUpEvent',
      'XpGrantedEvent',
      'StatsUpdatedEvent',
      'NftAccessoryEvent',
      'CustomDomainEvent',
    ],
  },

  soulbound_badge: {
    kind: 'soulbound_badge',
    title: 'Soulbound Credential / POAP / Certificate',
    tagline: 'Cryptographically non-transferable on-chain badges (has key only — no store)',
    description:
      'Dedicated Move 2024 Soulbound Credential contract omitting the `store` ability so badges cannot be transferred, listed, or sold on-chain, with issuer revocation and Display V2 support.',
    defaultStructSuffix: 'Badge',
    defaultTransferable: false,
    defaultLockInKiosk: false,
    defaultMutableMetadata: false,
    defaultRoyaltyBps: 0,
    defaultMintAccess: 'private',
    builtInFields: [
      { name: 'recipient', type: 'address', label: 'Recipient', defaultValue: '0x0', mutable: false, includeInDisplay: true },
      { name: 'credential_type', type: 'string', label: 'Credential', defaultValue: 'Attendance', mutable: false, includeInDisplay: true },
      { name: 'issued_at_ms', type: 'u64', label: 'Issued At (ms)', defaultValue: 0, mutable: false, includeInDisplay: true },
      { name: 'revoked', type: 'bool', label: 'Revoked', defaultValue: false, mutable: true, includeInDisplay: true },
      { name: 'issuer_note', type: 'string', label: 'Issuer Note', defaultValue: '', mutable: true, includeInDisplay: true },
    ],
    supportedActions: [
      {
        action: 'revoke_credential',
        moveFunction: 'revoke_credential',
        description: 'Marks a soulbound credential as revoked on-chain with a reason note.',
        requiresAdminCap: true,
        worksInKiosk: false,
        params: [
          { name: 'reason', type: 'string', required: false, description: 'Revocation reason / issuer note' },
        ],
      },
      ...COMMON_CUSTOM_ACTIONS,
    ],
    emittedEvents: [
      'CollectionCreatedEvent',
      'NftMintedEvent',
      'CredentialRevokedEvent',
      'CustomDomainEvent',
    ],
  },

  custom: {
    kind: 'custom',
    title: 'Custom Schema Move 2024 Contract',
    tagline: 'Define arbitrary typed on-chain fields (string, u64, bool, address) & custom events',
    description:
      'Fully customizable Sui Move 2024 NFT contract template. Define up to 16 typed struct fields, Display V2 field templates, transferability/soulbound policy, Kiosk royalties, and arbitrary custom domain events.',
    defaultStructSuffix: 'Token',
    defaultTransferable: true,
    defaultLockInKiosk: true,
    defaultMutableMetadata: true,
    defaultRoyaltyBps: 500,
    defaultMintAccess: 'private',
    builtInFields: [],
    supportedActions: [
      {
        action: 'update_custom_fields',
        moveFunction: 'set_attribute',
        description: 'Updates typed custom fields / dynamic attributes on a custom-schema NFT.',
        requiresAdminCap: false,
        worksInKiosk: true,
        params: [
          { name: 'fields', type: 'map', required: true, description: 'Key/value map of custom fields to update' },
        ],
      },
      ...COMMON_CUSTOM_ACTIONS,
    ],
    emittedEvents: [
      'CollectionCreatedEvent',
      'NftMintedEvent',
      'NftMutatedEvent',
      'CustomFieldsUpdatedEvent',
      'CustomDomainEvent',
    ],
  },
};

export function listNftTemplateDescriptors(): NftTemplateDescriptor[] {
  return NFT_TEMPLATE_KINDS.map((k) => NFT_TEMPLATE_CATALOG[k]);
}

export function getNftTemplateDescriptor(kind: string): NftTemplateDescriptor {
  const norm = String(kind || 'collectible_pfp').trim().toLowerCase() as NftTemplateKind;
  return NFT_TEMPLATE_CATALOG[norm] || NFT_TEMPLATE_CATALOG.collectible_pfp;
}
