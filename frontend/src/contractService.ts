import { createClient, createAccount } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { TransactionStatus } from "genlayer-js/types";
import { CONTRACT_ADDRESS } from "./chain";

type Hex = `0x${string}`;
const TIMEOUT_MS = 240_000;

// ----------------------------------------------------------------------------
// LIFECYCLE LABELS (mirror the contract enums)
// ----------------------------------------------------------------------------
// market status: 0 OPEN, 1 LOCKED, 2 RESOLVED, 3 DISPUTED, 4 SETTLED, 5 OVERTURNED
export const MARKET_STATUS = ["OPEN", "LOCKED", "RESOLVED", "DISPUTED", "SETTLED", "OVERTURNED"] as const;
// bucket status: 0 OPEN, 1 LOCKED, 2 WON, 3 LOST, 4 CLAIMED
export const BUCKET_STATUS = ["OPEN", "LOCKED", "WON", "LOST", "CLAIMED"] as const;
// bounty status: 0 OPEN, 1 CLAIMED
export const BOUNTY_STATUS = ["OPEN", "CLAIMED"] as const;

// ----------------------------------------------------------------------------
// DOMAIN TYPES
// ----------------------------------------------------------------------------
export interface MarketView {
  marketId: number;
  repoUrl: string;
  repoHash: string;
  submitter: string;
  status: number;
  createdEpoch: number;
  locksAtEpoch: number;
  resolvesAtEpoch: number;
  bucketIds: number[];
  verifiedCommits90d: number;
  verdict: string;
  rationale: string;
  resolvedEpoch: number;
  settledEpoch: number;
  oracle: string;
  oracleBondWei: string;
  totalStakeWei: string;
  protocolFeesWei: string;
  bountyPoolWei: string;
  bountyPoolRemainingWei: string;
  disputeId: number;
  disputeOpen: boolean;
  windowStartIso: string;
  windowEndIso: string;
  evidenceDigest: string;
  evidenceFirstSha: string;
  evidenceLastSha: string;
  challengeDeadlineEpoch: number;
  challengeConsumed: boolean;
}

export interface BucketView {
  bucketId: number;
  marketId: number;
  thresholdN: number;
  windowEpochs: number;
  labelTag: string;
  status: number;
  ammXWei: string;
  ammYShares: string;
  ammK: string;
  totalSharesOutstanding: string;
  totalWeiIn: string;
  totalFeesWei: string;
  payoutPoolWei: string;
  buyerCount: number;
  won: boolean;
}

export interface BookBucket {
  bucketId: number;
  thresholdN: number;
  windowEpochs: number;
  labelTag: string;
  status: number;
  ammXWei: string;
  ammYShares: string;
  totalSharesOutstanding: string;
  totalWeiIn: string;
  buyerCount: number;
  marginalPriceWeiPerShare: string;
  impliedYesProbBps: number;
  won: boolean;
  payoutPoolWei: string;
}

export interface MarketBook {
  marketId: number;
  repoUrl: string;
  status: number;
  verdict: string;
  verifiedCommits90d: number;
  locksAtEpoch: number;
  resolvesAtEpoch: number;
  currentEpoch: number;
  buckets: BookBucket[];
}

export interface PositionView {
  positionId: number;
  bucketId: number;
  holder: string;
  shares: string;
  weiIn: string;
  feesPaidWei: string;
  purchases: number;
  claimed: boolean;
  claimedWei: string;
}

export interface BountyView {
  bountyId: number;
  marketId: number;
  amountWei: string;
  proof: string;
  grantedEpoch: number;
  status: number;
}

export interface DisputeView {
  disputeId: number;
  marketId: number;
  challenger: string;
  bondWei: string;
  rationale: string;
  openedEpoch: number;
  resolved: boolean;
  succeeded: boolean;
  newVerifiedCommits90d: number;
  newVerdict: string;
  bountyPaidWei: string;
}

export interface PredictorProfile {
  address: string;
  reputationScore: number;
  marketsParticipated: number;
  winningPositions: number;
  losingPositions: number;
  totalWeiIn: string;
  totalWeiOut: string;
  bountiesWon: number;
  successfulChallenges: number;
  overturnedOracleCalls: number;
  registeredEpoch: number;
}

export interface GlobalStats {
  admin: string;
  currentEpoch: number;
  nextMarketId: number;
  nextBucketId: number;
  nextPositionId: number;
  nextBountyId: number;
  nextDisputeId: number;
  maintainedCount: number;
  staleCount: number;
  abandonedCount: number;
  overturnedCount: number;
  settledCount: number;
  badgeCount: number;
  totalProtocolFeesWei: string;
  totalBountiesPaidWei: string;
  totalDisputeBountyWei: string;
  totalStakeInMotionWei: string;
}

export interface QuoteResult {
  bucketId: number;
  weiIn: string;
  feeWei: string;
  netWei: string;
  sharesQuoted: number;
  marginalPriceWeiPerShare: string;
}

export interface CurveSample {
  weiIn: string;
  feeWei: string;
  netWei: string;
  sharesQuoted: number;
  marginalPriceWeiPerShare: string;
}

export interface MarketTiming {
  marketId: number;
  currentEpoch: number;
  locksAtEpoch: number;
  resolvesAtEpoch: number;
  epochsToLock: number;
  epochsToResolve: number;
  status: number;
  resolvedEpoch: number;
  settledEpoch: number;
}

export interface MarketSummary {
  marketId: number;
  status: number;
  verdict: string;
  verifiedCommits90d: number;
  bucketCount: number;
  winningBuckets: number;
  losingBuckets: number;
  totalBuyers: number;
  uniqueHolders: number;
  totalStakeWei: string;
  totalPayoutPoolWei: string;
  bountyPoolRemainingWei: string;
  protocolFeesWei: string;
  oracleBondWei: string;
}

export interface SettleSimBucket {
  bucketId: number;
  thresholdN: number;
  labelTag: string;
  totalWeiIn: string;
}

export interface SettleSimulation {
  marketId: number;
  hypotheticalCommits: number;
  predictedVerdict: string;
  winningBuckets: SettleSimBucket[];
  losingBuckets: SettleSimBucket[];
  winnersWeiTotal: string;
  losersWeiTotal: string;
  toWinnersWei: string;
  toBountyWei: string;
}

export interface OracleHistoryEntry {
  marketId: number;
  verdict: string;
  verifiedCommits90d: number;
  resolvedEpoch: number;
  settledEpoch: number;
  overturned: boolean;
}

export interface OracleHistory {
  oracle: string;
  marketsResolved: number;
  successful: number;
  overturned: number;
  successRateBps: number;
  history: OracleHistoryEntry[];
}

export interface PortfolioPosition {
  positionId: number;
  bucketId: number;
  marketId: number;
  shares: string;
  weiIn: string;
  claimed: boolean;
  claimedWei: string;
  bucketWon: boolean;
  marketStatus: number;
}

export interface HolderPortfolio {
  holder: string;
  positionCount: number;
  marketsTouched: number[];
  totalSharesHeld: string;
  totalWeiIn: string;
  totalClaimedWei: string;
  winningPositionCount: number;
  losingPositionCount: number;
  unclaimedCount: number;
  positions: PortfolioPosition[];
}

export interface LeaderboardEntry {
  address: string;
  reputationScore: number;
  marketsParticipated: number;
  winningPositions: number;
  losingPositions: number;
  successfulChallenges: number;
  totalWeiOut: string;
}

export interface BountyStats {
  totalBountiesPaidWei: string;
  totalDisputeBountyWei: string;
  totalMarketBountyPoolWei: string;
  totalMarketBountyRemainingWei: string;
  marketsWithActiveBounty: number;
}

export interface BucketAnalytics {
  bucketId: number;
  marketId: number;
  status: number;
  thresholdN: number;
  windowEpochs: number;
  labelTag: string;
  positionsCount: number;
  avgPositionShares: number;
  avgPositionWeiIn: string;
  maxPositionShares: number;
  maxPositionWeiIn: string;
  totalSharesOutstanding: string;
  totalWeiIn: string;
  totalFeesWei: string;
  marginalPriceWeiPerShare: string;
  payoutPoolWei: string;
  totalClaimedWei: string;
  won: boolean;
}

export interface ContractConstants {
  oracleBondRequiredWei: string;
  buyerMinBuyWei: string;
  protocolFeeBps: number;
  disputeBondBpsOfMarket: number;
  disputeWinBountyBps: number;
  maintainedFloor: number;
  staleFloor: number;
  initialReputation: number;
}

// ----------------------------------------------------------------------------
// CLIENTS
// ----------------------------------------------------------------------------
function readClient() {
  return createClient({ chain: studionet, account: createAccount() });
}
function writeClient(account: Hex) {
  return createClient({ chain: studionet, account });
}

async function waitAccepted(client: any, hash: Hex) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Transaction timed out")), TIMEOUT_MS);
  });
  try {
    await Promise.race([
      client.waitForTransactionReceipt({
        hash: hash as never,
        status: TransactionStatus.ACCEPTED,
        interval: 5000,
        retries: 64,
      }),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ----------------------------------------------------------------------------
// DEFENSIVE PARSING — works whether the RPC returns objects or positional arrays
// ----------------------------------------------------------------------------
function pick(obj: any, key: string, idx: number): any {
  if (obj == null) return undefined;
  if (Array.isArray(obj)) return obj[idx];
  if (typeof obj === "object" && key in obj) return obj[key];
  return undefined;
}
function S(v: any, d = ""): string {
  return v == null ? d : String(v);
}
function N(v: any, d = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}
function B(v: any): boolean {
  return Boolean(v);
}
function numArr(v: any): number[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => Number(x) || 0);
}
function strArr(v: any): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x));
}

// ----------------------------------------------------------------------------
// CONSTANTS (fallbacks; refined by getConstants())
// ----------------------------------------------------------------------------
export const ORACLE_BOND_REQUIRED_WEI = 5_000_000_000_000_000n; // 0.005 GEN
export const DISPUTE_BOND_MIN_WEI = 1_000_000_000_000_000n; // 0.001 GEN
export const BUYER_MIN_BUY_WEI = 10_000_000_000_000n; // 0.00001 GEN
export const PROTOCOL_FEE_BPS = 200n;

// ----------------------------------------------------------------------------
// WRITES
// ----------------------------------------------------------------------------
export async function registerPredictor(account: Hex): Promise<void> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "register_predictor",
    args: [],
    value: 0n,
  })) as Hex;
  await waitAccepted(wc, h);
}

export async function submitRepo(
  account: Hex,
  f: {
    repoUrl: string;
    locksInEpochs: number;
    resolvesInEpochs: number;
    windowStartIso: string;
    windowEndIso: string;
  }
): Promise<number> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "submit_repo",
    args: [
      f.repoUrl.trim(),
      f.locksInEpochs,
      f.resolvesInEpochs,
      f.windowStartIso.trim(),
      f.windowEndIso.trim(),
    ],
    value: 0n,
  })) as Hex;
  await waitAccepted(wc, h);
  const g = await getGlobalStats();
  return g.nextMarketId - 1;
}

export async function buyShares(account: Hex, bucketId: number, weiAmount: bigint): Promise<void> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "buy_shares",
    args: [bucketId],
    value: weiAmount,
  })) as Hex;
  await waitAccepted(wc, h);
}

export async function claimPayout(account: Hex, positionId: number): Promise<void> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "claim_payout",
    args: [positionId],
    value: 0n,
  })) as Hex;
  await waitAccepted(wc, h);
}

export async function lockMarket(account: Hex, marketId: number): Promise<void> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "lock_market",
    args: [marketId],
    value: 0n,
  })) as Hex;
  await waitAccepted(wc, h);
}

export async function resolveMarket(
  account: Hex,
  marketId: number,
  oracleBondWei: bigint
): Promise<void> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "resolve_market",
    args: [marketId],
    value: oracleBondWei,
  })) as Hex;
  await waitAccepted(wc, h);
}

export async function settleMarket(account: Hex, marketId: number): Promise<void> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "settle_market",
    args: [marketId],
    value: 0n,
  })) as Hex;
  await waitAccepted(wc, h);
}

export async function withdrawOracleBond(account: Hex, marketId: number): Promise<void> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "withdraw_oracle_bond",
    args: [marketId],
    value: 0n,
  })) as Hex;
  await waitAccepted(wc, h);
}

export async function disputeResolution(
  account: Hex,
  marketId: number,
  rationale: string,
  bondWei: bigint
): Promise<number> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "dispute_resolution",
    args: [marketId, rationale.trim()],
    value: bondWei,
  })) as Hex;
  await waitAccepted(wc, h);
  const g = await getGlobalStats();
  return g.nextDisputeId - 1;
}

export async function resolveDispute(
  account: Hex,
  disputeId: number
): Promise<void> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "resolve_dispute",
    args: [disputeId],
    value: 0n,
  })) as Hex;
  await waitAccepted(wc, h);
}

export async function grantRevivalBounty(
  account: Hex,
  f: { marketId: number; recipientHex: string; amountWei: bigint; proof: string }
): Promise<void> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "grant_revival_bounty",
    args: [f.marketId, f.recipientHex.trim(), f.amountWei, f.proof.trim()],
    value: 0n,
  })) as Hex;
  await waitAccepted(wc, h);
}

export async function advanceEpoch(account: Hex): Promise<void> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "advance_epoch",
    args: [],
    value: 0n,
  })) as Hex;
  await waitAccepted(wc, h);
}

export async function adminWithdrawProtocolFees(account: Hex, amountWei: bigint): Promise<void> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "admin_withdraw_protocol_fees",
    args: [amountWei],
    value: 0n,
  })) as Hex;
  await waitAccepted(wc, h);
}

export async function setAdmin(account: Hex, newAdmin: string): Promise<void> {
  const wc = writeClient(account);
  const h = (await wc.writeContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName: "set_admin",
    args: [newAdmin.trim()],
    value: 0n,
  })) as Hex;
  await waitAccepted(wc, h);
}

// ----------------------------------------------------------------------------
// VIEWS
// ----------------------------------------------------------------------------
async function read(functionName: string, args: any[] = []): Promise<any> {
  return readClient().readContract({
    address: CONTRACT_ADDRESS as Hex,
    functionName,
    args,
  });
}

export async function getMarket(marketId: number): Promise<MarketView> {
  const r: any = await read("get_market", [marketId]);
  return mapMarket(r, marketId);
}

function mapMarket(r: any, fallbackId = 0): MarketView {
  return {
    marketId: N(pick(r, "market_id", 0), fallbackId),
    repoUrl: S(pick(r, "repo_url", 1)),
    repoHash: S(pick(r, "repo_hash", 2)),
    submitter: S(pick(r, "submitter", 3)),
    status: N(pick(r, "status", 4)),
    createdEpoch: N(pick(r, "created_epoch", 5)),
    locksAtEpoch: N(pick(r, "locks_at_epoch", 6)),
    resolvesAtEpoch: N(pick(r, "resolves_at_epoch", 7)),
    bucketIds: numArr(pick(r, "bucket_ids", 8)),
    verifiedCommits90d: N(pick(r, "verified_commits_90d", 9)),
    verdict: S(pick(r, "verdict", 10)),
    rationale: S(pick(r, "rationale", 11)),
    resolvedEpoch: N(pick(r, "resolved_epoch", 12)),
    settledEpoch: N(pick(r, "settled_epoch", 13)),
    oracle: S(pick(r, "oracle", 14)),
    oracleBondWei: S(pick(r, "oracle_bond_wei", 15), "0"),
    totalStakeWei: S(pick(r, "total_stake_wei", 16), "0"),
    protocolFeesWei: S(pick(r, "protocol_fees_wei", 17), "0"),
    bountyPoolWei: S(pick(r, "bounty_pool_wei", 18), "0"),
    bountyPoolRemainingWei: S(pick(r, "bounty_pool_remaining_wei", 19), "0"),
    disputeId: N(pick(r, "dispute_id", 20)),
    disputeOpen: B(pick(r, "dispute_open", 21)),
    windowStartIso: S(pick(r, "window_start_iso", 22)),
    windowEndIso: S(pick(r, "window_end_iso", 23)),
    evidenceDigest: S(pick(r, "evidence_digest", 24)),
    evidenceFirstSha: S(pick(r, "evidence_first_sha", 25)),
    evidenceLastSha: S(pick(r, "evidence_last_sha", 26)),
    challengeDeadlineEpoch: N(pick(r, "challenge_deadline_epoch", 27)),
    challengeConsumed: B(pick(r, "challenge_consumed", 28)),
  };
}

export async function getMarketByRepo(repoUrl: string): Promise<MarketView> {
  const r: any = await read("get_market_by_repo", [repoUrl.trim()]);
  return mapMarket(r);
}

export async function getBucket(bucketId: number): Promise<BucketView> {
  const r: any = await read("get_bucket", [bucketId]);
  return {
    bucketId: N(pick(r, "bucket_id", 0), bucketId),
    marketId: N(pick(r, "market_id", 1)),
    thresholdN: N(pick(r, "threshold_n", 2)),
    windowEpochs: N(pick(r, "window_epochs", 3)),
    labelTag: S(pick(r, "label_tag", 4)),
    status: N(pick(r, "status", 5)),
    ammXWei: S(pick(r, "amm_x_wei", 6), "0"),
    ammYShares: S(pick(r, "amm_y_shares", 7), "0"),
    ammK: S(pick(r, "amm_k", 8), "0"),
    totalSharesOutstanding: S(pick(r, "total_shares_outstanding", 9), "0"),
    totalWeiIn: S(pick(r, "total_wei_in", 10), "0"),
    totalFeesWei: S(pick(r, "total_fees_wei", 11), "0"),
    payoutPoolWei: S(pick(r, "payout_pool_wei", 12), "0"),
    buyerCount: N(pick(r, "buyer_count", 13)),
    won: B(pick(r, "won", 14)),
  };
}

export async function getPosition(positionId: number): Promise<PositionView> {
  const r: any = await read("get_position", [positionId]);
  return mapPosition(r, positionId);
}

function mapPosition(r: any, fallbackId = 0): PositionView {
  return {
    positionId: N(pick(r, "position_id", 0), fallbackId),
    bucketId: N(pick(r, "bucket_id", 1)),
    holder: S(pick(r, "holder", 2)),
    shares: S(pick(r, "shares", 3), "0"),
    weiIn: S(pick(r, "wei_in", 4), "0"),
    feesPaidWei: S(pick(r, "fees_paid_wei", 5), "0"),
    purchases: N(pick(r, "purchases", 6)),
    claimed: B(pick(r, "claimed", 7)),
    claimedWei: S(pick(r, "claimed_wei", 8), "0"),
  };
}

export async function getBounty(bountyId: number): Promise<BountyView> {
  const r: any = await read("get_bounty", [bountyId]);
  return {
    bountyId: N(pick(r, "bounty_id", 0), bountyId),
    marketId: N(pick(r, "market_id", 1)),
    amountWei: S(pick(r, "amount_wei", 2), "0"),
    proof: S(pick(r, "proof", 3)),
    grantedEpoch: N(pick(r, "granted_epoch", 4)),
    status: N(pick(r, "status", 5)),
  };
}

export async function getDispute(disputeId: number): Promise<DisputeView> {
  const r: any = await read("get_dispute", [disputeId]);
  return mapDispute(r, disputeId);
}

function mapDispute(r: any, fallbackId = 0): DisputeView {
  return {
    disputeId: N(pick(r, "dispute_id", 0), fallbackId),
    marketId: N(pick(r, "market_id", 1)),
    challenger: S(pick(r, "challenger", 2)),
    bondWei: S(pick(r, "bond_wei", 3), "0"),
    rationale: S(pick(r, "rationale", 4)),
    openedEpoch: N(pick(r, "opened_epoch", 5)),
    resolved: B(pick(r, "resolved", 6)),
    succeeded: B(pick(r, "succeeded", 7)),
    newVerifiedCommits90d: N(pick(r, "new_verified_commits_90d", 8)),
    newVerdict: S(pick(r, "new_verdict", 9)),
    bountyPaidWei: S(pick(r, "bounty_paid_wei", 10), "0"),
  };
}

export async function getDisputeForMarket(marketId: number): Promise<DisputeView | null> {
  const r: any = await read("get_dispute_for_market", [marketId]);
  const has = pick(r, "has_dispute", 0);
  if (!has) return null;
  return mapDispute(r);
}

export async function getPredictorProfile(addrHex: string): Promise<PredictorProfile | null> {
  try {
    const r: any = await read("get_predictor_profile", [addrHex]);
    return {
      address: S(pick(r, "address", 0)),
      reputationScore: N(pick(r, "reputation_score", 1)),
      marketsParticipated: N(pick(r, "markets_participated", 2)),
      winningPositions: N(pick(r, "winning_positions", 3)),
      losingPositions: N(pick(r, "losing_positions", 4)),
      totalWeiIn: S(pick(r, "total_wei_in", 5), "0"),
      totalWeiOut: S(pick(r, "total_wei_out", 6), "0"),
      bountiesWon: N(pick(r, "bounties_won", 7)),
      successfulChallenges: N(pick(r, "successful_challenges", 8)),
      overturnedOracleCalls: N(pick(r, "overturned_oracle_calls", 9)),
      registeredEpoch: N(pick(r, "registered_epoch", 10)),
    };
  } catch {
    return null;
  }
}

export async function getGlobalStats(): Promise<GlobalStats> {
  const r: any = await read("get_global_stats", []);
  return {
    admin: S(pick(r, "admin", 0)),
    currentEpoch: N(pick(r, "current_epoch", 1)),
    nextMarketId: N(pick(r, "next_market_id", 2)),
    nextBucketId: N(pick(r, "next_bucket_id", 3)),
    nextPositionId: N(pick(r, "next_position_id", 4)),
    nextBountyId: N(pick(r, "next_bounty_id", 5)),
    nextDisputeId: N(pick(r, "next_dispute_id", 6)),
    maintainedCount: N(pick(r, "maintained_count", 7)),
    staleCount: N(pick(r, "stale_count", 8)),
    abandonedCount: N(pick(r, "abandoned_count", 9)),
    overturnedCount: N(pick(r, "overturned_count", 10)),
    settledCount: N(pick(r, "settled_count", 11)),
    badgeCount: N(pick(r, "badge_count", 12)),
    totalProtocolFeesWei: S(pick(r, "total_protocol_fees_wei", 13), "0"),
    totalBountiesPaidWei: S(pick(r, "total_bounties_paid_wei", 14), "0"),
    totalDisputeBountyWei: S(pick(r, "total_dispute_bounty_wei", 15), "0"),
    totalStakeInMotionWei: S(pick(r, "total_stake_in_motion_wei", 16), "0"),
  };
}

export async function getMarketBook(marketId: number): Promise<MarketBook> {
  const r: any = await read("get_market_book", [marketId]);
  const rawBuckets = pick(r, "buckets", 8) ?? [];
  const buckets: BookBucket[] = (Array.isArray(rawBuckets) ? rawBuckets : []).map((b: any) => ({
    bucketId: N(pick(b, "bucket_id", 0)),
    thresholdN: N(pick(b, "threshold_n", 1)),
    windowEpochs: N(pick(b, "window_epochs", 2)),
    labelTag: S(pick(b, "label_tag", 3)),
    status: N(pick(b, "status", 4)),
    ammXWei: S(pick(b, "amm_x_wei", 5), "0"),
    ammYShares: S(pick(b, "amm_y_shares", 6), "0"),
    totalSharesOutstanding: S(pick(b, "total_shares_outstanding", 7), "0"),
    totalWeiIn: S(pick(b, "total_wei_in", 8), "0"),
    buyerCount: N(pick(b, "buyer_count", 9)),
    marginalPriceWeiPerShare: S(pick(b, "marginal_price_wei_per_share", 10), "0"),
    impliedYesProbBps: N(pick(b, "implied_yes_prob_bps", 11)),
    won: B(pick(b, "won", 12)),
    payoutPoolWei: S(pick(b, "payout_pool_wei", 13), "0"),
  }));
  return {
    marketId: N(pick(r, "market_id", 0), marketId),
    repoUrl: S(pick(r, "repo_url", 1)),
    status: N(pick(r, "status", 2)),
    verdict: S(pick(r, "verdict", 3)),
    verifiedCommits90d: N(pick(r, "verified_commits_90d", 4)),
    locksAtEpoch: N(pick(r, "locks_at_epoch", 5)),
    resolvesAtEpoch: N(pick(r, "resolves_at_epoch", 6)),
    currentEpoch: N(pick(r, "current_epoch", 7)),
    buckets,
  };
}

export async function getMarketSummary(marketId: number): Promise<MarketSummary> {
  const r: any = await read("get_market_summary", [marketId]);
  return {
    marketId: N(pick(r, "market_id", 0), marketId),
    status: N(pick(r, "status", 1)),
    verdict: S(pick(r, "verdict", 2)),
    verifiedCommits90d: N(pick(r, "verified_commits_90d", 3)),
    bucketCount: N(pick(r, "bucket_count", 4)),
    winningBuckets: N(pick(r, "winning_buckets", 5)),
    losingBuckets: N(pick(r, "losing_buckets", 6)),
    totalBuyers: N(pick(r, "total_buyers", 7)),
    uniqueHolders: N(pick(r, "unique_holders", 8)),
    totalStakeWei: S(pick(r, "total_stake_wei", 9), "0"),
    totalPayoutPoolWei: S(pick(r, "total_payout_pool_wei", 10), "0"),
    bountyPoolRemainingWei: S(pick(r, "bounty_pool_remaining_wei", 11), "0"),
    protocolFeesWei: S(pick(r, "protocol_fees_wei", 12), "0"),
    oracleBondWei: S(pick(r, "oracle_bond_wei", 13), "0"),
  };
}

export async function quoteBuy(bucketId: number, weiAmount: bigint): Promise<QuoteResult> {
  const r: any = await read("quote_buy", [bucketId, weiAmount.toString()]);
  return {
    bucketId: N(pick(r, "bucket_id", 0), bucketId),
    weiIn: S(pick(r, "wei_in", 1), "0"),
    feeWei: S(pick(r, "fee_wei", 2), "0"),
    netWei: S(pick(r, "net_wei", 3), "0"),
    sharesQuoted: N(pick(r, "shares_quoted", 4)),
    marginalPriceWeiPerShare: S(pick(r, "marginal_price_wei_per_share", 5), "0"),
  };
}

export async function getAmmCurveQuote(bucketId: number, sampleCount: number): Promise<CurveSample[]> {
  const r: any = await read("get_amm_curve_quote", [bucketId, sampleCount]);
  if (!Array.isArray(r)) return [];
  return r.map((s: any) => ({
    weiIn: S(pick(s, "wei_in", 0), "0"),
    feeWei: S(pick(s, "fee_wei", 1), "0"),
    netWei: S(pick(s, "net_wei", 2), "0"),
    sharesQuoted: N(pick(s, "shares_quoted", 3)),
    marginalPriceWeiPerShare: S(pick(s, "marginal_price_wei_per_share", 4), "0"),
  }));
}

export async function getMarketTiming(marketId: number): Promise<MarketTiming> {
  const r: any = await read("get_market_timing", [marketId]);
  return {
    marketId: N(pick(r, "market_id", 0), marketId),
    currentEpoch: N(pick(r, "current_epoch", 1)),
    locksAtEpoch: N(pick(r, "locks_at_epoch", 2)),
    resolvesAtEpoch: N(pick(r, "resolves_at_epoch", 3)),
    epochsToLock: N(pick(r, "epochs_to_lock", 4)),
    epochsToResolve: N(pick(r, "epochs_to_resolve", 5)),
    status: N(pick(r, "status", 6)),
    resolvedEpoch: N(pick(r, "resolved_epoch", 7)),
    settledEpoch: N(pick(r, "settled_epoch", 8)),
  };
}

export async function predictSettleOutcome(
  marketId: number,
  hypotheticalCommits: number
): Promise<SettleSimulation> {
  const r: any = await read("predict_settle_outcome", [marketId, hypotheticalCommits]);
  const mapSim = (arr: any): SettleSimBucket[] =>
    (Array.isArray(arr) ? arr : []).map((b: any) => ({
      bucketId: N(pick(b, "bucket_id", 0)),
      thresholdN: N(pick(b, "threshold_n", 1)),
      labelTag: S(pick(b, "label_tag", 2)),
      totalWeiIn: S(pick(b, "total_wei_in", 3), "0"),
    }));
  return {
    marketId: N(pick(r, "market_id", 0), marketId),
    hypotheticalCommits: N(pick(r, "hypothetical_commits", 1)),
    predictedVerdict: S(pick(r, "predicted_verdict", 2)),
    winningBuckets: mapSim(pick(r, "winning_buckets", 3)),
    losingBuckets: mapSim(pick(r, "losing_buckets", 4)),
    winnersWeiTotal: S(pick(r, "winners_wei_total", 5), "0"),
    losersWeiTotal: S(pick(r, "losers_wei_total", 6), "0"),
    toWinnersWei: S(pick(r, "to_winners_wei", 7), "0"),
    toBountyWei: S(pick(r, "to_bounty_wei", 8), "0"),
  };
}

export async function getOracleHistory(oracleHex: string): Promise<OracleHistory> {
  const r: any = await read("get_oracle_history", [oracleHex]);
  const rawHistory = pick(r, "history", 5) ?? [];
  const history: OracleHistoryEntry[] = (Array.isArray(rawHistory) ? rawHistory : []).map((e: any) => ({
    marketId: N(pick(e, "market_id", 0)),
    verdict: S(pick(e, "verdict", 1)),
    verifiedCommits90d: N(pick(e, "verified_commits_90d", 2)),
    resolvedEpoch: N(pick(e, "resolved_epoch", 3)),
    settledEpoch: N(pick(e, "settled_epoch", 4)),
    overturned: B(pick(e, "overturned", 5)),
  }));
  return {
    oracle: S(pick(r, "oracle", 0)),
    marketsResolved: N(pick(r, "markets_resolved", 1)),
    successful: N(pick(r, "successful", 2)),
    overturned: N(pick(r, "overturned", 3)),
    successRateBps: N(pick(r, "success_rate_bps", 4)),
    history,
  };
}

export async function getHolderPortfolio(holderHex: string): Promise<HolderPortfolio> {
  const r: any = await read("get_holder_portfolio", [holderHex]);
  const rawPos = pick(r, "positions", 9) ?? [];
  const positions: PortfolioPosition[] = (Array.isArray(rawPos) ? rawPos : []).map((p: any) => ({
    positionId: N(pick(p, "position_id", 0)),
    bucketId: N(pick(p, "bucket_id", 1)),
    marketId: N(pick(p, "market_id", 2)),
    shares: S(pick(p, "shares", 3), "0"),
    weiIn: S(pick(p, "wei_in", 4), "0"),
    claimed: B(pick(p, "claimed", 5)),
    claimedWei: S(pick(p, "claimed_wei", 6), "0"),
    bucketWon: B(pick(p, "bucket_won", 7)),
    marketStatus: N(pick(p, "market_status", 8)),
  }));
  return {
    holder: S(pick(r, "holder", 0), holderHex),
    positionCount: N(pick(r, "position_count", 1)),
    marketsTouched: numArr(pick(r, "markets_touched", 2)),
    totalSharesHeld: S(pick(r, "total_shares_held", 3), "0"),
    totalWeiIn: S(pick(r, "total_wei_in", 4), "0"),
    totalClaimedWei: S(pick(r, "total_claimed_wei", 5), "0"),
    winningPositionCount: N(pick(r, "winning_position_count", 6)),
    losingPositionCount: N(pick(r, "losing_position_count", 7)),
    unclaimedCount: N(pick(r, "unclaimed_count", 8)),
    positions,
  };
}

export async function getLeaderboard(topN: number): Promise<LeaderboardEntry[]> {
  const r: any = await read("get_leaderboard", [topN]);
  if (!Array.isArray(r)) return [];
  return r.map((e: any) => ({
    address: S(pick(e, "address", 0)),
    reputationScore: N(pick(e, "reputation_score", 1)),
    marketsParticipated: N(pick(e, "markets_participated", 2)),
    winningPositions: N(pick(e, "winning_positions", 3)),
    losingPositions: N(pick(e, "losing_positions", 4)),
    successfulChallenges: N(pick(e, "successful_challenges", 5)),
    totalWeiOut: S(pick(e, "total_wei_out", 6), "0"),
  }));
}

export async function getBountyStats(): Promise<BountyStats> {
  const r: any = await read("get_bounty_stats", []);
  return {
    totalBountiesPaidWei: S(pick(r, "total_bounties_paid_wei", 0), "0"),
    totalDisputeBountyWei: S(pick(r, "total_dispute_bounty_wei", 1), "0"),
    totalMarketBountyPoolWei: S(pick(r, "total_market_bounty_pool_wei", 2), "0"),
    totalMarketBountyRemainingWei: S(pick(r, "total_market_bounty_remaining_wei", 3), "0"),
    marketsWithActiveBounty: N(pick(r, "markets_with_active_bounty", 4)),
  };
}

export async function getBucketAnalytics(bucketId: number): Promise<BucketAnalytics> {
  const r: any = await read("get_bucket_analytics", [bucketId]);
  return {
    bucketId: N(pick(r, "bucket_id", 0), bucketId),
    marketId: N(pick(r, "market_id", 1)),
    status: N(pick(r, "status", 2)),
    thresholdN: N(pick(r, "threshold_n", 3)),
    windowEpochs: N(pick(r, "window_epochs", 4)),
    labelTag: S(pick(r, "label_tag", 5)),
    positionsCount: N(pick(r, "positions_count", 6)),
    avgPositionShares: N(pick(r, "avg_position_shares", 7)),
    avgPositionWeiIn: S(pick(r, "avg_position_wei_in", 8), "0"),
    maxPositionShares: N(pick(r, "max_position_shares", 9)),
    maxPositionWeiIn: S(pick(r, "max_position_wei_in", 10), "0"),
    totalSharesOutstanding: S(pick(r, "total_shares_outstanding", 11), "0"),
    totalWeiIn: S(pick(r, "total_wei_in", 12), "0"),
    totalFeesWei: S(pick(r, "total_fees_wei", 13), "0"),
    marginalPriceWeiPerShare: S(pick(r, "marginal_price_wei_per_share", 14), "0"),
    payoutPoolWei: S(pick(r, "payout_pool_wei", 15), "0"),
    totalClaimedWei: S(pick(r, "total_claimed_wei", 16), "0"),
    won: B(pick(r, "won", 17)),
  };
}

export async function getConstants(): Promise<ContractConstants> {
  const r: any = await read("get_constants", []);
  return {
    oracleBondRequiredWei: S(pick(r, "ORACLE_BOND_REQUIRED_WEI", 0), ORACLE_BOND_REQUIRED_WEI.toString()),
    buyerMinBuyWei: S(pick(r, "BUYER_MIN_BUY_WEI", 0), BUYER_MIN_BUY_WEI.toString()),
    protocolFeeBps: N(pick(r, "PROTOCOL_FEE_BPS", 0), Number(PROTOCOL_FEE_BPS)),
    disputeBondBpsOfMarket: N(pick(r, "DISPUTE_BOND_BPS_OF_MARKET", 0), 1500),
    disputeWinBountyBps: N(pick(r, "DISPUTE_WIN_BOUNTY_BPS", 0), 4000),
    maintainedFloor: N(pick(r, "MAINTAINED_FLOOR", 0), 20),
    staleFloor: N(pick(r, "STALE_FLOOR", 0), 3),
    initialReputation: N(pick(r, "INITIAL_REPUTATION", 0), 500),
  };
}

// ----------------------------------------------------------------------------
// EXTRA VIEW TYPES (previously-unwired read methods)
// ----------------------------------------------------------------------------
export interface Counts {
  nextMarketId: number;
  nextBucketId: number;
  nextPositionId: number;
  nextDisputeId: number;
  maintainedCount: number;
  staleCount: number;
  abandonedCount: number;
  overturnedCount: number;
  settledCount: number;
  currentEpoch: number;
  totalProtocolFeesWei: string;
  totalBountiesPaidWei: string;
}

export interface HoldersOverview {
  predictorCount: number;
  avgReputation: number;
  totalWeiIn: string;
  totalWeiOut: string;
  winningPositionsTotal: number;
  losingPositionsTotal: number;
}

export interface AmmStateBucket {
  bucketId: number;
  labelTag: string;
  thresholdN: number;
  ammXWei: string;
  ammYShares: string;
  ammMarginalPriceWeiPerShare: string;
  totalSharesOutstanding: string;
  buyerCount: number;
}

export interface MarketAmmState {
  marketId: number;
  status: number;
  currentEpoch: number;
  buckets: AmmStateBucket[];
  totalXWei: string;
  totalYShares: string;
}

export interface PayoutHolder {
  positionId: number;
  holder: string;
  shares: string;
  expectedPayoutWei: string;
  claimed: boolean;
}

export interface PayoutBucket {
  bucketId: number;
  thresholdN: number;
  windowEpochs: number;
  labelTag: string;
  won: boolean;
  payoutPoolWei: string;
  holders: PayoutHolder[];
}

export interface BucketHolder {
  positionId: number;
  holder: string;
  shares: string;
  weiIn: string;
  purchases: number;
  claimed: boolean;
  claimedWei: string;
}

export interface HolderMarketPositionEntry {
  positionId: number;
  bucketId: number;
  shares: string;
  weiIn: string;
  claimed: boolean;
  claimedWei: string;
}

export interface HolderMarketPosition {
  marketId: number;
  holder: string;
  totalSharesHeld: string;
  totalWeiIn: string;
  positionCount: number;
  positions: HolderMarketPositionEntry[];
}

export interface RepoMarketHistory {
  repoUrl: string;
  exists: boolean;
  marketId: number;
  status: number;
  verdict: string;
  verifiedCommits90d: number;
  resolvedEpoch: number;
  settledEpoch: number;
  rationale: string;
}

// -- get_counts: compact "||"-delimited counters ------------------------------
export async function getCounts(): Promise<Counts> {
  const raw = S(await read("get_counts", []));
  const p = raw.split("||");
  const at = (i: number) => p[i] ?? "0";
  return {
    nextMarketId: N(at(0)),
    nextBucketId: N(at(1)),
    nextPositionId: N(at(2)),
    nextDisputeId: N(at(3)),
    maintainedCount: N(at(4)),
    staleCount: N(at(5)),
    abandonedCount: N(at(6)),
    overturnedCount: N(at(7)),
    settledCount: N(at(8)),
    currentEpoch: N(at(9)),
    totalProtocolFeesWei: at(10) || "0",
    totalBountiesPaidWei: at(11) || "0",
  };
}

// -- get_holders_overview ----------------------------------------------------
export async function getHoldersOverview(): Promise<HoldersOverview> {
  const r: any = await read("get_holders_overview", []);
  return {
    predictorCount: N(pick(r, "predictor_count", 0)),
    avgReputation: N(pick(r, "avg_reputation", 1)),
    totalWeiIn: S(pick(r, "total_wei_in", 2), "0"),
    totalWeiOut: S(pick(r, "total_wei_out", 3), "0"),
    winningPositionsTotal: N(pick(r, "winning_positions_total", 4)),
    losingPositionsTotal: N(pick(r, "losing_positions_total", 5)),
  };
}

// -- get_market_amm_state ----------------------------------------------------
export async function getMarketAmmState(marketId: number): Promise<MarketAmmState> {
  const r: any = await read("get_market_amm_state", [marketId]);
  const rawBuckets = pick(r, "buckets", 3) ?? [];
  const buckets: AmmStateBucket[] = (Array.isArray(rawBuckets) ? rawBuckets : []).map((b: any) => ({
    bucketId: N(pick(b, "bucket_id", 0)),
    labelTag: S(pick(b, "label_tag", 1)),
    thresholdN: N(pick(b, "threshold_n", 2)),
    ammXWei: S(pick(b, "amm_x_wei", 3), "0"),
    ammYShares: S(pick(b, "amm_y_shares", 4), "0"),
    ammMarginalPriceWeiPerShare: S(pick(b, "amm_marginal_price_wei_per_share", 5), "0"),
    totalSharesOutstanding: S(pick(b, "total_shares_outstanding", 6), "0"),
    buyerCount: N(pick(b, "buyer_count", 7)),
  }));
  return {
    marketId: N(pick(r, "market_id", 0), marketId),
    status: N(pick(r, "status", 1)),
    currentEpoch: N(pick(r, "current_epoch", 2)),
    buckets,
    totalXWei: S(pick(r, "total_x_wei", 4), "0"),
    totalYShares: S(pick(r, "total_y_shares", 5), "0"),
  };
}

// -- get_market_payouts_table ------------------------------------------------
export async function getMarketPayoutsTable(marketId: number): Promise<PayoutBucket[]> {
  const r: any = await read("get_market_payouts_table", [marketId]);
  if (!Array.isArray(r)) return [];
  return r.map((bk: any) => {
    const rawHolders = pick(bk, "holders", 6) ?? [];
    const holders: PayoutHolder[] = (Array.isArray(rawHolders) ? rawHolders : []).map((h: any) => ({
      positionId: N(pick(h, "position_id", 0)),
      holder: S(pick(h, "holder", 1)),
      shares: S(pick(h, "shares", 2), "0"),
      expectedPayoutWei: S(pick(h, "expected_payout_wei", 3), "0"),
      claimed: B(pick(h, "claimed", 4)),
    }));
    return {
      bucketId: N(pick(bk, "bucket_id", 0)),
      thresholdN: N(pick(bk, "threshold_n", 1)),
      windowEpochs: N(pick(bk, "window_epochs", 2)),
      labelTag: S(pick(bk, "label_tag", 3)),
      won: B(pick(bk, "won", 4)),
      payoutPoolWei: S(pick(bk, "payout_pool_wei", 5), "0"),
      holders,
    };
  });
}

// -- get_bucket_holders ------------------------------------------------------
export async function getBucketHolders(bucketId: number): Promise<BucketHolder[]> {
  const r: any = await read("get_bucket_holders", [bucketId]);
  if (!Array.isArray(r)) return [];
  return r.map((h: any) => ({
    positionId: N(pick(h, "position_id", 0)),
    holder: S(pick(h, "holder", 1)),
    shares: S(pick(h, "shares", 2), "0"),
    weiIn: S(pick(h, "wei_in", 3), "0"),
    purchases: N(pick(h, "purchases", 4)),
    claimed: B(pick(h, "claimed", 5)),
    claimedWei: S(pick(h, "claimed_wei", 6), "0"),
  }));
}

// -- list_positions_for_bucket -----------------------------------------------
export async function listPositionsForBucket(bucketId: number): Promise<number[]> {
  return numArr(await read("list_positions_for_bucket", [bucketId]));
}

// -- get_holder_market_position ----------------------------------------------
export async function getHolderMarketPosition(
  marketId: number,
  holderHex: string
): Promise<HolderMarketPosition> {
  const r: any = await read("get_holder_market_position", [marketId, holderHex]);
  const rawPos = pick(r, "positions", 5) ?? [];
  const positions: HolderMarketPositionEntry[] = (Array.isArray(rawPos) ? rawPos : []).map((p: any) => ({
    positionId: N(pick(p, "position_id", 0)),
    bucketId: N(pick(p, "bucket_id", 1)),
    shares: S(pick(p, "shares", 2), "0"),
    weiIn: S(pick(p, "wei_in", 3), "0"),
    claimed: B(pick(p, "claimed", 4)),
    claimedWei: S(pick(p, "claimed_wei", 5), "0"),
  }));
  return {
    marketId: N(pick(r, "market_id", 0), marketId),
    holder: S(pick(r, "holder", 1), holderHex),
    totalSharesHeld: S(pick(r, "total_shares_held", 2), "0"),
    totalWeiIn: S(pick(r, "total_wei_in", 3), "0"),
    positionCount: N(pick(r, "position_count", 4)),
    positions,
  };
}

// -- get_repo_market_history -------------------------------------------------
export async function getRepoMarketHistory(repoUrl: string): Promise<RepoMarketHistory> {
  const r: any = await read("get_repo_market_history", [repoUrl.trim()]);
  return {
    repoUrl: S(pick(r, "repo_url", 0), repoUrl),
    exists: B(pick(r, "exists", 1)),
    marketId: N(pick(r, "market_id", 2)),
    status: N(pick(r, "status", 3)),
    verdict: S(pick(r, "verdict", 4)),
    verifiedCommits90d: N(pick(r, "verified_commits_90d", 5)),
    resolvedEpoch: N(pick(r, "resolved_epoch", 6)),
    settledEpoch: N(pick(r, "settled_epoch", 7)),
    rationale: S(pick(r, "rationale", 8)),
  };
}

// -- list_bounties_of --------------------------------------------------------
export async function listBountiesOf(holderHex: string): Promise<number[]> {
  return numArr(await read("list_bounties_of", [holderHex]));
}

// -- list helpers -------------------------------------------------------------
export async function listMarkets(): Promise<number[]> {
  return numArr(await read("list_markets", []));
}
export async function listOpenMarkets(): Promise<number[]> {
  return numArr(await read("list_open_markets", []));
}
export async function listSettledMarkets(): Promise<number[]> {
  return numArr(await read("list_settled_markets", []));
}
export async function listDisputedMarkets(): Promise<number[]> {
  return numArr(await read("list_disputed_markets", []));
}
export async function listDisputes(): Promise<number[]> {
  return numArr(await read("list_disputes", []));
}
export async function listPredictors(): Promise<string[]> {
  return strArr(await read("list_predictors", []));
}
export async function listBucketsForMarket(marketId: number): Promise<number[]> {
  return numArr(await read("list_buckets_for_market", [marketId]));
}
export async function listPositionsOf(holderHex: string): Promise<number[]> {
  return numArr(await read("list_positions_of", [holderHex]));
}
export async function listBountiesForMarket(marketId: number): Promise<number[]> {
  return numArr(await read("list_bounties_for_market", [marketId]));
}

// -- aggregate loaders --------------------------------------------------------
export async function loadAllMarkets(): Promise<MarketView[]> {
  const ids = await listMarkets();
  if (ids.length === 0) return [];
  const rows = await Promise.all(
    ids.map(async (id) => {
      try {
        return await getMarket(id);
      } catch {
        return null;
      }
    })
  );
  return rows.filter((r): r is MarketView => r !== null);
}

export async function loadDisputeBoard(): Promise<DisputeView[]> {
  const ids = await listDisputedMarkets();
  if (ids.length === 0) return [];
  const rows = await Promise.all(
    ids.map(async (mid) => {
      try {
        return await getDisputeForMarket(mid);
      } catch {
        return null;
      }
    })
  );
  return rows.filter((r): r is DisputeView => r !== null);
}

export async function loadMarketBounties(marketId: number): Promise<BountyView[]> {
  const ids = await listBountiesForMarket(marketId);
  if (ids.length === 0) return [];
  const rows = await Promise.all(
    ids.map(async (id) => {
      try {
        return await getBounty(id);
      } catch {
        return null;
      }
    })
  );
  return rows.filter((r): r is BountyView => r !== null);
}

// -- wei formatting helpers ---------------------------------------------------
export function weiToGen(wei: string | bigint, decimals = 6): string {
  try {
    const w = typeof wei === "bigint" ? wei : BigInt(wei || "0");
    const base = 10n ** 18n;
    const whole = w / base;
    const frac = w % base;
    const fracStr = frac.toString().padStart(18, "0").slice(0, decimals).replace(/0+$/, "");
    return fracStr ? `${whole}.${fracStr}` : `${whole}`;
  } catch {
    return "0";
  }
}

export function genToWei(gen: string): bigint {
  const trimmed = (gen || "0").trim();
  if (!trimmed) return 0n;
  const [whole, frac = ""] = trimmed.split(".");
  const fracPadded = (frac + "0".repeat(18)).slice(0, 18);
  try {
    return BigInt(whole || "0") * 10n ** 18n + BigInt(fracPadded || "0");
  } catch {
    return 0n;
  }
}
