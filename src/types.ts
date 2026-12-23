export interface CompanionConfig {
  repoRoot: string;
  runtimeDir: string;
  cacheDir: string;
  charactersDir: string;
  historyDir: string;
  oauthTokenPath: string;
  liveStatePath: string;
  syncStatePath: string;
  activeBuildPath: string;
  hudFeedPath: string;
  league: string;
  winUser: string;
  gameDir: string;
  clientLog: string;
  latestClientLog: string;
  myGamesDir: string | null;
  localBuildsDir: string;
  repoBuildsDir: string;
  activeCharacterOverride: string;
  oauthClientId: string;
  oauthClientSecret: string;
  oauthRedirectUri: string;
  gggApiBaseUrl: string;
  gggOAuthBaseUrl: string;
}

export interface SessionCharacter {
  name: string;
  className: string | null;
  level: number | null;
  deaths: number;
  lastEventAt?: string;
}

export interface ZoneEntry {
  name: string;
  areaCode: string | null;
  areaLevel: number | null;
  enteredAt: string;
}

export interface LevelUpEvent {
  timestamp: string;
  character: string;
  className: string;
  level: number;
}

export interface DeathEvent {
  timestamp: string;
  character: string;
  zone: string | null;
}

export interface WhisperEvent {
  timestamp: string;
  direction: "from" | "to";
  player: string;
  message: string;
}

export interface ParsedClientLog {
  gateway: string | null;
  gatewayPingMs: number | null;
  activeCharacter: SessionCharacter | null;
  sessionCharacters: SessionCharacter[];
  currentZone: ZoneEntry | null;
  recentZones: ZoneEntry[];
  levelUps: LevelUpEvent[];
  deaths: DeathEvent[];
  totalDeaths: number;
  whispers: WhisperEvent[];
  parsedLines: number;
}

export interface ClientLogSuccess extends ParsedClientLog {
  ok: true;
  sourceFile: string;
  mtimeIso: string;
  mtimeMs: number;
  sizeBytes: number;
  secondsSinceUpdate: number;
  likelyRunning: boolean;
  overrideApplied: boolean;
}

export interface ClientLogError {
  ok: false;
  error: string;
  sourceFile: string | null;
  likelyRunning: false;
}

export type ClientLogResult = ClientLogSuccess | ClientLogError;

export interface LocalGameConfig {
  ok: boolean;
  configPath: string | null;
  settings: Record<string, string>;
  filterFiles: string[];
  buildPlannerFiles: string[];
  error?: string;
}

export type LocalBuildKind = "pob2_xml" | "ingame_build";

export interface LocalBuildInfo {
  name: string;
  path: string;
  kind: LocalBuildKind;
  mtimeIso: string;
  mtimeMs: number;
  sizeBytes: number;
}

export interface ParsedClipboardNonItem {
  isPoeItem: false;
  raw: string;
}

export interface ParsedClipboardItem {
  isPoeItem: true;
  itemClass: string | null;
  rarity: string | null;
  name: string | null;
  baseType: string | null;
  itemLevel: number | null;
  quality: number | null;
  sockets: string | null;
  requirements: Record<string, string>;
  enchantLines: string[];
  implicits: string[];
  explicits: string[];
  corrupted: boolean;
  unidentified: boolean;
  metrics?: TradeItemMetrics;
  sections: string[][];
  raw: string;
}

export type ParsedClipboardResult = ParsedClipboardNonItem | ParsedClipboardItem;

export interface ClipboardReadResult {
  ok: boolean;
  isPoeItem: boolean;
  error?: string;
  raw: string;
  item: ParsedClipboardItem | null;
}

export interface RateLimitInfo {
  accountPolicy: string | null;
  accountState: string | null;
  ipPolicy: string | null;
  ipState: string | null;
  retryAfterSec: number | null;
}

export type CacheSource = "live" | "cache" | "stale_cache" | "cache_miss" | "error";

export type CachedFetchResult<T> =
  | {
      ok: true;
      source: "live" | "cache" | "stale_cache";
      ageSec: number;
      warning?: string;
      data: T;
    }
  | {
      ok: false;
      source: "error" | "cache_miss";
      error: string;
      data: null;
    };

export interface CacheEntrySummary {
  key: string;
  ageSec: number;
  sizeBytes: number;
}

export interface ActiveLeague {
  id: string;
  text: string;
}

export type ActiveLeaguesResult =
  | {
      ok: true;
      source: "live" | "cache" | "stale_cache";
      ageSec: number;
      warning?: string;
      activeChallengeLeague: string;
      leagues: ActiveLeague[];
    }
  | {
      ok: false;
      source: "error" | "cache_miss";
      error: string;
      data: null;
    };

export interface CurrencyLine {
  id: string;
  name: string;
  primaryValue: number | null;
  volumePrimaryValue: number | null;
  maxVolumeCurrency: string | null;
  maxVolumeRate: number | null;
  totalChange7d: number | null;
}

export interface CurrencyLookupEntry {
  id: string;
  name: string;
  divineValue: number | null;
  exaltedValue: number | null;
  chaosValue: number | null;
  volumePrimaryValue: number | null;
  totalChange7d: number | null;
}

export type CurrencyLookupResult =
  | {
      ok: true;
      query: string;
      league: string;
      source: "live" | "cache" | "stale_cache";
      ageSec: number;
      warning?: string;
      primaryCurrency: string;
      matches: CurrencyLookupEntry[];
    }
  | {
      ok: false;
      query: string;
      league: string;
      source: "error" | "cache_miss";
      error: string;
    };

export type LiveEconomyResult =
  | {
      ok: true;
      source: "live" | "cache" | "stale_cache";
      ageSec: number;
      warning?: string;
      league: string;
      primaryCurrency: string;
      ratesPerPrimary: Record<string, number>;
      topCurrencies: CurrencyLine[];
    }
  | {
      ok: false;
      source: "error" | "cache_miss";
      error: string;
      data: null;
    };

export interface MetaClassStat {
  class: string;
  percentage: number;
  trend: number;
}

export type MetaSnapshotResult =
  | {
      ok: true;
      source: "live" | "cache" | "stale_cache";
      ageSec: number;
      warning?: string;
      leagueName: string;
      leagueUrl?: string;
      totalIndexed: number;
      topClasses: MetaClassStat[];
    }
  | {
      ok: false;
      source: CacheSource;
      error: string;
      data?: null;
    };

export interface WikiSearchEntry {
  title: string;
  url: string;
  summary: string | null;
}

export type WikiLookupResult =
  | {
      ok: true;
      query: string;
      source: "live" | "cache" | "stale_cache";
      results: WikiSearchEntry[];
    }
  | {
      ok: false;
      query: string;
      error: string;
    };

export interface TradeStatEntry {
  id: string;
  text: string;
  type: string;
}

export interface TradeStatFilterInput {
  id?: string;
  text?: string;
  min?: number;
  max?: number;
}

export type TradeListingStatus = "securable" | "available" | "online";
export type TradeSortField = "price" | "dps" | "pdps" | "edps" | "ar" | "ev" | "es";

export interface TradeSearchParams {
  league?: string;
  category?: string;
  name?: string;
  type?: string;
  rarity?: string;
  maxLevel?: number;
  maxStr?: number;
  maxDex?: number;
  maxInt?: number;
  minDps?: number;
  minPdps?: number;
  minEdps?: number;
  minArmour?: number;
  minEvasion?: number;
  minEs?: number;
  minSpirit?: number;
  minBlock?: number;
  maxPrice?: number;
  priceCurrency?: string;
  status?: TradeListingStatus;
  sort?: TradeSortField;
  stats?: TradeStatFilterInput[];
  limit?: number;
}

export interface TradeItemMetrics {
  dps?: number;
  pdps?: number;
  edps?: number;
  aps?: number;
  crit?: number;
  armour?: number;
  evasion?: number;
  es?: number;
  block?: number;
  spirit?: number;
}

export interface TradeResolvedStat {
  input: string;
  id: string;
  text: string;
  min?: number;
  max?: number;
}

export interface TradeListingItem {
  id: string;
  name: string | null;
  baseType: string;
  rarity: string;
  ilvl: number | null;
  quality?: number | null;
  levelReq: number | null;
  strReq?: number | null;
  dexReq?: number | null;
  intReq?: number | null;
  sockets?: number;
  price: { amount: number; currency: string; type?: string } | null;
  goldFee: number | null;
  seller: string | null;
  indexed: string | null;
  implicits: string[];
  explicits: string[];
  enchants: string[];
  runes: string[];
  fractured?: string[];
  desecrated?: string[];
  corrupted: boolean;
  metrics?: TradeItemMetrics;
  itemUrl?: string;
}

export type TradeSearchResult =
  | {
      ok: true;
      league: string;
      queryId: string;
      tradeUrl: string;
      total: number;
      resolvedCategory: string | null;
      resolvedStats: TradeResolvedStat[];
      listings: TradeListingItem[];
    }
  | {
      ok: false;
      league: string;
      error: string;
    };

export interface OAuthTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  [key: string]: unknown;
}

export interface StoredOAuthToken extends OAuthTokenResponse {
  savedAt: number;
  expiresAt: number | null;
}

export interface OAuthStatus {
  configured: boolean;
  clientType: "confidential" | "public_pkce" | "unconfigured";
  redirectUri: string;
  hasToken: boolean;
  hasRefreshToken: boolean;
  tokenValid: boolean;
  canRefresh: boolean;
  expiresAtIso: string | null;
  scope: string | null;
}

export type OAuthStatusLike = Pick<OAuthStatus, "tokenValid"> & Partial<Pick<OAuthStatus, "canRefresh">>;

export interface OAuthDraftEmail {
  to: string;
  subject: string;
  body: string;
}

export interface OAuthLoginResult {
  ok: true;
  authorizeUrl: string;
  status: OAuthStatus;
}

export interface GggItemProperty {
  name?: string;
  values?: Array<Array<string | number>>;
}

export interface GggGem {
  baseType?: string;
  typeLine?: string;
  name?: string;
  properties?: GggItemProperty[];
  level?: number;
  quality?: number;
  enabled?: boolean;
  corrupted?: boolean;
}

export interface GggItem {
  id?: string;
  inventoryId?: string;
  x?: number;
  rarity?: string;
  frameType?: number;
  name?: string;
  baseType?: string;
  typeLine?: string;
  ilvl?: number;
  properties?: GggItemProperty[];
  requirements?: GggItemProperty[];
  enchantMods?: string[];
  runeMods?: string[];
  implicitMods?: string[];
  explicitMods?: string[];
  craftedMods?: string[];
  fracturedMods?: string[];
  corrupted?: boolean;
  socketedItems?: GggGem[];
}

export interface GggSkillEntry extends GggGem {
  slot?: string | null;
  gems?: GggGem[];
  socketedItems?: GggGem[];
}

export interface GggCharacterPassives {
  hashes?: Array<number | string>;
  hashes_ex?: Array<number | string>;
}

export interface GggCharacterData {
  name?: string;
  class?: string;
  level?: number;
  league?: string;
  equipment?: GggItem[];
  inventory?: GggItem[];
  skills?: GggSkillEntry[];
  passives?: GggCharacterPassives;
  [key: string]: unknown;
}

export interface GggCharacterPayload {
  character: GggCharacterData;
  [key: string]: unknown;
}

export interface GggProfileResponse {
  uuid?: string;
  name?: string;
  realm?: string;
  [key: string]: unknown;
}

export interface GggCharacterListResponse {
  characters?: GggCharacterData[];
  [key: string]: unknown;
}

export interface CharacterItem {
  slot: string;
  name: string | null;
  baseType: string;
  rarity: string;
  ilvl: number | null;
  quality: number | null;
  levelReq: number | null;
  enchantMods: string[];
  runeMods: string[];
  implicitMods: string[];
  explicitMods: string[];
  craftedMods: string[];
  fracturedMods: string[];
  corrupted: boolean;
  metrics?: TradeItemMetrics;
}

export interface CharacterGem {
  name: string;
  level: number;
  quality: number;
  enabled: boolean;
  corrupted: boolean;
}

export interface CharacterSkillGroup {
  slot: string | null;
  source?: string | null;
  weaponSets?: number[];
  enabled?: boolean;
  gems: CharacterGem[];
}

export interface CharacterBuildModel {
  source: "ggg-oauth" | "local-xml" | "clipboard";
  name: string;
  className: string;
  ascendancy: string | null;
  level: number;
  league: string | null;
  fetchedAt: string;
  equipment: CharacterItem[];
  inventory?: CharacterItem[];
  skillGroups: CharacterSkillGroup[];
  passiveNodeIds: number[];
  passiveCount: number;
  reportedStats?: Record<string, number>;
}

export interface GearResistances {
  fire: number;
  cold: number;
  lightning: number;
  chaos: number;
}

export interface GearTotals {
  flatLife: number;
  flatEnergyShield: number;
  flatMana: number;
  strength: number;
  dexterity: number;
  intelligence: number;
  allAttributes: number;
  movementSpeed: number;
  spirit: number;
}

export interface SlotHighlight {
  slot: string;
  rarity: string;
  label: string;
  ilvl: number | null;
  keyMods: string[];
}

export type PassiveNodeKind = "keystone" | "notable" | "ascendancy";

export interface PassiveTreeNodeInfo {
  name: string;
  kind: PassiveNodeKind;
  ascendancy?: string;
  stats: string[];
}

export interface PassiveTreeIndex {
  treeVersion?: string;
  nodes: Record<string, PassiveTreeNodeInfo>;
}

export interface ResolvedPassiveNode {
  id: number;
  name: string;
  kind: PassiveNodeKind;
  ascendancy?: string;
  stats: string[];
}

export interface ResolvedPassiveSummary {
  totalNodes: number;
  matchedCount: number;
  keystones: ResolvedPassiveNode[];
  ascendancyNotables: ResolvedPassiveNode[];
  notables: ResolvedPassiveNode[];
}

export interface BuildAnalysis {
  gearResistances: GearResistances;
  gearTotals: GearTotals;
  emptySlots: string[];
  slotHighlights: SlotHighlight[];
  warnings: string[];
  notes: string[];
  passives?: ResolvedPassiveSummary;
}

export interface StoredActiveBuild {
  build: CharacterBuildModel;
  analysis: BuildAnalysis;
  sourceRef: string;
  syncedAt: string;
}

export type BuildProviderName = "ggg-oauth" | "local-xml" | "clipboard";
export type BuildSyncSource = "auto" | BuildProviderName;

export interface BuildProviderCandidate {
  provider: BuildProviderName;
  ref: string;
  matchedCharacter: boolean;
  mtimeMs?: number;
  buildName?: string;
}

export type BuildProviderSelection =
  | BuildProviderCandidate
  | {
      provider: null;
      reason: string;
    };

export type BuildProviderConfig = Pick<CompanionConfig, "league"> &
  Partial<
    Pick<
      CompanionConfig,
      "oauthClientId" | "oauthClientSecret" | "oauthRedirectUri" | "oauthTokenPath"
    >
  >;

export type LocalBuildRef = Pick<LocalBuildInfo, "name" | "path" | "kind" | "mtimeMs">;

export interface SelectBuildProviderOptions {
  charName?: string | null;
  source?: BuildSyncSource;
  localBuilds?: LocalBuildRef[];
  oauthStatus?: OAuthStatusLike | null;
}

export interface StoredSyncState {
  providerUsed: BuildProviderName;
  characterName: string | null;
  sourceRef: string;
  rawJsonPath?: string;
  mtimeMs?: number;
  syncedAt: string;
}

export interface SyncAttemptFailure {
  provider: BuildProviderName;
  error: string;
}

export interface SyncCharacterSummary {
  name: string;
  class: string | null;
  level: number | null;
  league: string | null;
  equippedCount: number;
}

export interface SyncSuccess {
  ok: true;
  providerUsed: BuildProviderName;
  characterName: string | null;
  sourceRef: string;
  rawJsonPath?: string;
  matchedActiveCharacter?: boolean;
  syncedAt: string;
  cached: boolean;
  characterSummary: SyncCharacterSummary;
  build: CharacterBuildModel;
  analysis: BuildAnalysis;
  attempted?: SyncAttemptFailure[];
}

export interface SyncFailure {
  ok: false;
  providerUsed: BuildProviderName | null;
  characterName: string | null;
  sourceRef?: string;
  error: string;
  attempted?: SyncAttemptFailure[];
}

export type SyncResult = SyncSuccess | SyncFailure;

export interface BuildStatePreview {
  ok: boolean;
  lastSync: StoredSyncState | null;
  activeBuild: StoredActiveBuild | null;
  recommendedProvider: BuildProviderSelection;
}

export interface ProviderStatusEntry {
  ready: boolean;
  note?: string;
  [key: string]: unknown;
}

export interface ProvidersStatus {
  localClientLog: { ready: boolean; source: string | null };
  localGameConfig: { ready: boolean; path: string | null };
  windowsClipboard: { ready: boolean; command: string };
  gggOAuth: OAuthStatus & { ready: boolean; note: string };
  localBuildFallback: {
    ready: boolean;
    count: number;
    buildsDir: string;
    latest: { name: string; mtimeIso: string } | null;
    note: string;
  };
  trade2Api: { ready: boolean; endpoint: string; note: string };
  wikiApi: { ready: boolean; endpoint: string };
  localCache: {
    ready: boolean;
    dir: string;
    entryCount: number;
    entries: CacheEntrySummary[];
  };
  publicApis: { ready: boolean; endpoints: string[] };
}

export interface SnapshotPublicApis {
  leagues?: ActiveLeaguesResult;
  economy?: LiveEconomyResult;
  meta?: MetaSnapshotResult;
}

export interface UnifiedSnapshot {
  generatedAt: string;
  configuredLeague: string;
  localClient: {
    log: ClientLogResult;
    config: LocalGameConfig;
    builds: LocalBuildInfo[];
  };
  providers: ProvidersStatus;
  publicApis: SnapshotPublicApis;
  buildState: SyncResult | BuildStatePreview | null;
  clipboard: ClipboardReadResult | null;
}

export interface SyncCharacterOptions {
  charName?: string | null;
  source?: BuildSyncSource;
  force?: boolean;
}

export interface BuildSnapshotOptions {
  includeEconomy?: boolean;
  includeBuild?: boolean;
  includeClipboard?: boolean;
  syncBuild?: boolean;
  charName?: string | null;
  forceApi?: boolean;
  forceSync?: boolean;
  cacheOnly?: boolean;
}

export type ZoneCategory = "map" | "combat" | "town" | "hideout";

export interface SessionZoneRun {
  name: string;
  areaCode: string | null;
  areaLevel: number | null;
  category: ZoneCategory;
  startedAt: string;
  endedAt: string | null;
  durationSec: number;
  deaths: number;
  levelUps: number;
}

export type SessionStats =
  | {
      ok: true;
      sourceFile: string;
      activeCharacter: SessionCharacter | null;
      sessionStartedAt: string | null;
      lastEventAt: string | null;
      totalDurationSec: number;
      combatDurationSec: number;
      townHideoutDurationSec: number;
      hideoutPercent: number;
      totalZonesEntered: number;
      combatZonesRun: number;
      mapsRun: number;
      averageMapDurationSec: number | null;
      averageCombatDurationSec: number | null;
      totalDeaths: number;
      levelUps: LevelUpEvent[];
      recentRuns: SessionZoneRun[];
      recentWhispers: WhisperEvent[];
      deathProfile: SessionDeathProfile;
      tradeSummary: SessionTradeSummary;
    }
  | {
      ok: false;
      error: string;
    };

export interface ZoneDeathStat {
  zone: string;
  areaLevel: number | null;
  category: ZoneCategory;
  deaths: number;
}

export interface SessionDeathProfile {
  totalDeaths: number;
  deadliestZone: string | null;
  highestDeathAreaLevel: number | null;
  byZone: ZoneDeathStat[];
  buildRiskHints: string[];
}

export interface ParsedTradeWhisper {
  timestamp: string;
  direction: "incoming" | "outgoing";
  player: string;
  item: string;
  priceAmount: number | null;
  priceCurrency: string | null;
  league: string | null;
  rawMessage: string;
}

export interface SessionTradeSummary {
  totalTradeWhispers: number;
  incomingCount: number;
  outgoingCount: number;
  incomingCurrencyTotals: Record<string, number>;
  outgoingCurrencyTotals: Record<string, number>;
  recentTrades: ParsedTradeWhisper[];
}

export interface LocalFilterFileInfo {
  fileName: string;
  path: string;
  sizeBytes: number;
  mtimeIso: string;
  ageDays: number;
  versionHint: string | null;
  strictnessHint: string | null;
}

export interface LootFilterReport {
  ok: boolean;
  myGamesDir: string | null;
  activeFilterId: string | null;
  loadedSuccessfully: boolean | null;
  sourceKind: "online_synced" | "local_file" | "unknown" | "none";
  onlineFiltersCount: number;
  localFilters: LocalFilterFileInfo[];
  warnings: string[];
}

export interface ItemStatSummary {
  fireRes: number;
  coldRes: number;
  lightningRes: number;
  chaosRes: number;
  flatLife: number;
  flatEnergyShield: number;
  flatMana: number;
  strength: number;
  dexterity: number;
  intelligence: number;
  movementSpeed: number;
  spirit: number;
}

export type ItemEvaluationResult =
  | {
      ok: true;
      clipboardItem: ParsedClipboardItem;
      matchedSlot: string | null;
      equippedItem: CharacterItem | null;
      candidateStats: ItemStatSummary;
      equippedStats: ItemStatSummary | null;
      deltas: ItemStatSummary | null;
      candidateMetrics?: TradeItemMetrics | null;
      equippedMetrics?: TradeItemMetrics | null;
      metricDeltas?: TradeItemMetrics | null;
      verdict: string;
      highlights: string[];
      priceCheck: TradeSearchResult | null;
    }
  | {
      ok: false;
      error: string;
    };

export interface BuildHistorySlotEntry {
  label: string;
  rarity: string;
  ilvl: number | null;
}

export interface BuildHistoryEntry {
  syncedAt: string;
  provider: BuildProviderName;
  name: string;
  className: string;
  ascendancy: string | null;
  level: number;
  league: string | null;
  passiveCount: number;
  keystones: string[];
  gearResistances: GearResistances;
  gearTotals: GearTotals;
  reportedStats?: Record<string, number>;
  equipmentSummary: Record<string, BuildHistorySlotEntry>;
}

export interface BuildHistoryDiff {
  fromSyncedAt: string;
  toSyncedAt: string;
  levelDelta: number;
  passiveDelta: number;
  gearResDeltas: GearResistances;
  statDeltas: Record<string, number>;
  changedSlots: Array<{ slot: string; before: string | null; after: string | null }>;
  addedKeystones: string[];
  removedKeystones: string[];
}

export type BuildHistoryReport =
  | {
      ok: true;
      characterName: string;
      entries: BuildHistoryEntry[];
      latestDiff: BuildHistoryDiff | null;
    }
  | {
      ok: false;
      characterName: string | null;
      error: string;
    };

export type UpgradeFocus = "auto" | "resistances" | "life" | "es" | "dps";

export interface UpgradeSearchParams {
  slot?: string;
  maxPrice?: number;
  priceCurrency?: string;
  focus?: UpgradeFocus;
  status?: TradeListingStatus;
  limit?: number;
  league?: string;
}

export interface RankedUpgradeCandidate {
  listing: TradeListingItem;
  score: number;
  statDeltas: ItemStatSummary;
  metricDeltas: TradeItemMetrics | null;
  highlights: string[];
  warnings: string[];
}

export type UpgradeSearchResult =
  | {
      ok: true;
      characterName: string;
      targetSlot: string;
      resolvedCategory: string;
      equippedLabel: string | null;
      focus: UpgradeFocus;
      appliedCaps: {
        maxLevel: number;
        maxStr?: number;
        maxDex?: number;
        maxInt?: number;
      };
      appliedFilters: string[];
      relaxedFallback: boolean;
      totalMatches: number;
      tradeUrl: string;
      candidates: RankedUpgradeCandidate[];
    }
  | {
      ok: false;
      error: string;
    };

export interface DiscoveredCharacter {
  name: string;
  className: string | null;
  level: number | null;
  league: string | null;
  sources: string[];
  active: boolean;
}

export interface CharacterListReport {
  ok: true;
  league: string;
  activeCharacter: string | null;
  characters: DiscoveredCharacter[];
  oauthQueried: boolean;
  oauthError?: string;
}

export type RuneTier = "lesser" | "normal" | "greater" | "soul_core";
export type RuneEffectKind =
  | "fire_res"
  | "cold_res"
  | "lightning_res"
  | "chaos_res"
  | "life"
  | "mana"
  | "phys_dmg"
  | "armour_ev_es"
  | "all_res"
  | "spirit"
  | "other";

export interface SocketedRuneInfo {
  slot: string;
  itemLabel: string;
  runeName: string;
  tier: RuneTier;
  kind: RuneEffectKind;
  estimatedValue: number | null;
  corrupted: boolean;
}

export interface RuneRecommendation {
  slot: string;
  itemLabel: string;
  action: "upgrade_tier" | "swap_element" | "add_socket_rune";
  currentRune: string | null;
  suggestedRune: string;
  reason: string;
  resDeltas: GearResistances;
  otherGain?: string;
}

export type RuneOptimizationReport =
  | {
      ok: true;
      characterName: string;
      currentResistances: GearResistances;
      projectedResistances: GearResistances;
      socketedRunes: SocketedRuneInfo[];
      recommendations: RuneRecommendation[];
      notes: string[];
    }
  | {
      ok: false;
      error: string;
    };

export interface ResistancePlanParams {
  totalBudget?: number;
  priceCurrency?: string;
  maxSlots?: number;
  slots?: string[];
  includeRuneSwaps?: boolean;
  status?: TradeListingStatus;
  league?: string;
}

export interface SlotPlanPick {
  slot: string;
  equippedLabel: string | null;
  candidate: RankedUpgradeCandidate;
  tradeUrl: string;
  budgetAllocated: number;
}

export type ResistancePlanResult =
  | {
      ok: true;
      characterName: string;
      totalBudget: number;
      priceCurrency: string;
      beforeResistances: GearResistances;
      afterRuneResistances: GearResistances;
      projectedResistances: GearResistances;
      runeRecommendations: RuneRecommendation[];
      slotPicks: SlotPlanPick[];
      estimatedTotalCost: number;
      remainingDeficit: number;
      warnings: string[];
    }
  | {
      ok: false;
      error: string;
    };

export type InventoryTriageCategory = "upgrade" | "price_check" | "vendor";

export interface InventoryTriageEntry {
  index: number;
  label: string;
  rarity: string;
  ilvl: number | null;
  matchedSlot: string | null;
  category: InventoryTriageCategory;
  scoreDelta: number | null;
  highlights: string[];
  reason: string;
  priceCheck?: TradeSearchResult | null;
}

export type InventoryTriageReport =
  | {
      ok: true;
      characterName: string | null;
      source: "ggg-inventory" | "raw-items";
      totalScanned: number;
      upgrades: InventoryTriageEntry[];
      priceChecks: InventoryTriageEntry[];
      vendor: InventoryTriageEntry[];
    }
  | {
      ok: false;
      error: string;
    };

export interface CraftActionEstimate {
  action: string;
  currencyName: string;
  quantity: number;
  unitExalted: number | null;
  totalExalted: number | null;
  totalChaos: number | null;
  note: string;
}

export type CraftVsBuyReport =
  | {
      ok: true;
      targetLabel: string;
      slot: string | null;
      ilvl: number | null;
      corrupted: boolean;
      league: string;
      economySource: "live" | "cache" | "stale_cache" | "unavailable";
      actions: CraftActionEstimate[];
      totalEstimatedExalted: number | null;
      totalEstimatedChaos: number | null;
      tradeComparableMinPrice: {
        amount: number;
        currency: string;
        tradeUrl: string;
        totalMatches: number;
      } | null;
      recommendation: "craft" | "buy" | "skip";
      reasons: string[];
    }
  | {
      ok: false;
      error: string;
    };

export type HudFeedKind = "upgrades" | "resistance_plan" | "clipboard_eval" | "craft_check" | "runes";

export interface HudItemTooltip {
  name: string | null;
  baseType: string;
  rarity: string;
  itemClass?: string | null;
  ilvl?: number | null;
  quality?: number | null;
  sockets?: number | null;
  requirements?: {
    level?: number | null;
    str?: number | null;
    dex?: number | null;
    int?: number | null;
  };
  metrics?: TradeItemMetrics;
  enchants?: string[];
  runes?: string[];
  implicits?: string[];
  fractured?: string[];
  desecrated?: string[];
  explicits?: string[];
  corrupted?: boolean;
  price?: string | null;
  goldFee?: number | null;
  seller?: string | null;
  indexed?: string | null;
  deltas?: string[];
}

export interface HudFeedItemCard {
  label: string;
  badge?: string;
  price?: string;
  details?: string;
  tradeUrl?: string;
  teleportUrl?: string;
  tooltip?: HudItemTooltip;
}

export interface HudFeedEntry {
  id: string;
  kind: HudFeedKind;
  timestamp: string;
  title: string;
  subtitle?: string;
  verdict?: string;
  tradeUrl?: string;
  items?: HudFeedItemCard[];
  warnings?: string[];
}

export interface HudStatePayload {
  generatedAt: string;
  league: string;
  clientRunning: boolean;
  logUpdatedSecAgo: number | null;
  activeCharacter: {
    name: string;
    className: string;
    ascendancy: string | null;
    level: number;
    source: string;
    syncedAt: string;
  } | null;
  resistances: {
    fire: number;
    cold: number;
    lightning: number;
    chaos: number;
    overcaps: { fire: number; cold: number; lightning: number; chaos: number };
    source: "snapshot" | "gear";
  } | null;
  vitals: {
    life?: number;
    es?: number;
    mana?: number;
    spiritFree?: number;
    spiritTotal?: number;
    dps?: number;
    str?: number;
    reqStr?: number;
    dex?: number;
    reqDex?: number;
    int?: number;
    reqInt?: number;
  } | null;
  keystones: string[];
  warnings: string[];
  runes: RuneOptimizationReport | null;
  session: SessionStats;
  economy: {
    primaryCurrency: string;
    exaltedPerDivine: number | null;
    chaosPerDivine: number | null;
    source: string;
  } | null;
  historyDiff: BuildHistoryDiff | null;
  feed: HudFeedEntry[];
}
