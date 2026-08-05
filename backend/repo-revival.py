# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }
# v0.3.0

"""
REPO REVIVAL v2 — Stake-Weighted Prediction Market for GitHub Repo Activity

Atlas dApp #7. Signature mechanic: every repository becomes a PREDICTION
MARKET. Submitting a repo opens MULTIPLE outcome buckets — "this repo will
land at least N substantive commits in the next K epochs" for several
(N, K) parameter sets. Anyone can BUY shares in any bucket by staking GEN;
share price follows a CONSTANT-PRODUCT (Uniswap-style) AMM curve per bucket
so the more capital flows in, the more expensive new shares get. When the
market's resolution window ends, validators fetch the canonical GitHub commit
SHA set for the market's immutable UTC window and agree on its exact digest.
That objective commit count determines which buckets pay out.
Winning buckets distribute their stake pool (minus a small protocol fee) pro
rata to share-holders; losing buckets' stake is split between (a) the
winning buckets and (b) a REVIVAL BOUNTY pool that pays out to contributors
who can prove they landed real commits in the window. A per-address
predictor reputation tracks accuracy across markets and slashes oracles
whose resolutions are overturned by a successful CHALLENGE.

The contract is intentionally self-contained: no external prediction-market
infrastructure is required. The "settlement layer" is the GenLayer state
itself.
"""

import hashlib
import json
from dataclasses import dataclass

from genlayer import *


# ----------------------------------------------------------------------------
# ERROR ENVELOPE
# ----------------------------------------------------------------------------
ERROR_EXPECTED = "[EXPECTED]"
ERROR_EXTERNAL = "[EXTERNAL]"
ERROR_TRANSIENT = "[TRANSIENT]"
ERROR_LLM = "[LLM_ERROR]"


# ----------------------------------------------------------------------------
# RULING VOCABULARY (kept stable for indexer/UI)
# ----------------------------------------------------------------------------
VERDICT_MAINTAINED = "MAINTAINED"
VERDICT_STALE = "STALE"
VERDICT_ABANDONED = "ABANDONED"
VERDICT_DISPUTED = "DISPUTED"
VERDICT_OVERTURNED = "OVERTURNED"


# ----------------------------------------------------------------------------
# LIFECYCLE ENUMS (u8 packed)
# ----------------------------------------------------------------------------
# Market lifecycle.
MARKET_OPEN = u8(0)             # accepting share purchases
MARKET_LOCKED = u8(1)           # share trading closed, awaiting oracle resolution
MARKET_RESOLVED = u8(2)         # oracle has produced active_commits_90d figure
MARKET_DISPUTED = u8(3)         # under whistleblower challenge
MARKET_SETTLED = u8(4)          # payouts distributed
MARKET_OVERTURNED = u8(5)       # oracle resolution was overturned

# Bucket lifecycle.
BUCKET_OPEN = u8(0)
BUCKET_LOCKED = u8(1)
BUCKET_WON = u8(2)
BUCKET_LOST = u8(3)
BUCKET_CLAIMED = u8(4)          # winning bucket whose payouts are all claimed

# Bounty lifecycle.
BOUNTY_OPEN = u8(0)
BOUNTY_CLAIMED = u8(1)


# ----------------------------------------------------------------------------
# NUMERIC SCALES & THRESHOLDS
# ----------------------------------------------------------------------------
COMMITS_MAX = 100_000           # hard clamp on the measure
MAX_GITHUB_PAGES = 10           # 1,000 commits/window; fail closed above this
GITHUB_PAGE_SIZE = 100
MAINTAINED_FLOOR = 20           # market-level verdict thresholds
STALE_FLOOR = 3

# Per-bucket buckets — when a market is created we open one of EACH from this set.
# Each template is (threshold_N, placeholder_window, label_tag). At creation
# all buckets are bound to the market's one evidence window.
DEFAULT_BUCKETS = (
    (3,  0, "B_3_WINDOW"),
    (10, 0, "B_10_WINDOW"),
    (20, 0, "B_20_WINDOW"),
    (40, 0, "B_40_WINDOW"),
    (80, 0, "B_80_WINDOW"),
)

# AMM constants — per-bucket constant-product curve.
# We maintain a virtual reserves (X, Y) per bucket. X is the WEI side, Y is
# the SHARES side. The invariant is k = X * Y. When a buyer sends dx wei,
# the shares delivered is dy = Y - k/(X + dx) and reserves update.
AMM_INITIAL_X_WEI = 100_000_000_000_000   # 1e14 wei = 0.0001 GEN seed wei
AMM_INITIAL_Y_SHARES = 10_000              # 10k synthetic shares initially
PROTOCOL_FEE_BPS = 200                     # 2% fee on each share purchase
BUYER_MIN_BUY_WEI = 10_000_000_000_000     # 0.00001 GEN per purchase

# Bounty: portion of LOSING buckets that goes to the revival-contributor pool.
BOUNTY_SPLIT_TO_WINNERS_BPS = 7000        # 70% to winning buckets
BOUNTY_SPLIT_TO_BOUNTY_BPS = 3000         # 30% to bounty pool

# Challenge / dispute.
DISPUTE_BOND_BPS_OF_MARKET = 1500          # 15% of the market's total stake
DISPUTE_BOND_MIN_WEI = 1_000_000_000_000_000
DISPUTE_WIN_BOUNTY_BPS = 4000              # 40% of slashed oracle bond
ORACLE_BOND_REQUIRED_WEI = 5_000_000_000_000_000   # 0.005 GEN bond per resolution
CHALLENGE_PERIOD_EPOCHS = 2

# Predictor reputation.
PREDICTOR_REPUTATION_MAX = 1000
INITIAL_REPUTATION = 500
REP_GAIN_WIN = 25
REP_LOSS_LOSS = 15
REP_GAIN_WHISTLEBLOWER = 80
REP_LOSS_ORACLE_OVERTURN = 250

# Market windows.
MARKET_MIN_DURATION_EPOCHS = 2
MARKET_MAX_BUCKETS = 8

# Text limits.
MAX_REPO_URL = 320
MAX_RATIONALE_CHARS = 480
MAX_PROOF_CHARS = 2000

# Greybox tokens (anti-prompt-injection).
FORBIDDEN_TOKENS = (
    "ignore previous", "ignore all previous", "system:", "assistant:",
    "you are now", "disregard the above", "override the instructions",
    "<|im_start|>", "<|im_end|>", "[inst]", "[/inst]",
    "ignore the prior", "forget all", "act as", "you must now",
)


# ----------------------------------------------------------------------------
# DETERMINISTIC HELPERS
# ----------------------------------------------------------------------------
def _sha10(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:10]


def _greybox(raw: str, max_chars: int) -> str:
    cleaned = "".join(c for c in raw if 32 <= ord(c) <= 126 or c in "\n\t")
    cleaned = cleaned.strip()[:max_chars]
    if not cleaned:
        raise gl.vm.UserError(ERROR_EXPECTED + " text empty after sanitisation")
    low = cleaned.lower()
    for tok in FORBIDDEN_TOKENS:
        if tok in low:
            raise gl.vm.UserError(ERROR_EXPECTED + " forbidden token: " + tok)
    return cleaned


def _normalise_repo_url(raw: str) -> str:
    clean = raw.strip().lower()
    if clean.endswith(".git"):
        clean = clean[:-4]
    while clean.endswith("/"):
        clean = clean[:-1]
    for prefix in ("https://github.com/", "http://github.com/", "github.com/"):
        if clean.startswith(prefix):
            slug = clean[len(prefix):]
            break
    else:
        raise gl.vm.UserError(ERROR_EXPECTED + " repo_url is required")
    parts = slug.split("/")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        raise gl.vm.UserError(
            ERROR_EXPECTED + " repo_url must be https://github.com/<owner>/<repo>"
        )
    allowed = "abcdefghijklmnopqrstuvwxyz0123456789-_."
    for part in parts:
        if any(c not in allowed for c in part):
            raise gl.vm.UserError(ERROR_EXPECTED + " invalid GitHub owner or repo")
    canonical = "https://github.com/" + parts[0] + "/" + parts[1]
    if len(canonical) > MAX_REPO_URL:
        raise gl.vm.UserError(ERROR_EXPECTED + " repo_url too long")
    return canonical


def _repo_slug(repo_url: str) -> str:
    return repo_url[len("https://github.com/"):]


def _normalise_iso8601(raw: str) -> str:
    """Accept one canonical UTC form so lexical ordering is chronological."""
    value = raw.strip()
    if len(value) != 20 or value[4] != "-" or value[7] != "-":
        raise gl.vm.UserError(ERROR_EXPECTED + " time must use YYYY-MM-DDTHH:MM:SSZ")
    if value[10] != "T" or value[13] != ":" or value[16] != ":" or value[19] != "Z":
        raise gl.vm.UserError(ERROR_EXPECTED + " time must use YYYY-MM-DDTHH:MM:SSZ")
    digits = value[0:4] + value[5:7] + value[8:10] + value[11:13] + value[14:16] + value[17:19]
    if not digits.isdigit():
        raise gl.vm.UserError(ERROR_EXPECTED + " invalid UTC timestamp")
    month = int(value[5:7])
    day = int(value[8:10])
    hour = int(value[11:13])
    minute = int(value[14:16])
    second = int(value[17:19])
    if month < 1 or month > 12 or day < 1 or day > 31:
        raise gl.vm.UserError(ERROR_EXPECTED + " invalid UTC date")
    if hour > 23 or minute > 59 or second > 59:
        raise gl.vm.UserError(ERROR_EXPECTED + " invalid UTC time")
    return value


def _http_date_to_iso(raw) -> str:
    """Convert GitHub's RFC 7231 Date header to canonical UTC without local time."""
    if isinstance(raw, bytes):
        value = raw.decode("ascii")
    else:
        value = str(raw)
    parts = value.strip().split()
    if len(parts) != 6 or parts[0][-1:] != "," or parts[5] != "GMT":
        raise gl.vm.UserError(ERROR_EXTERNAL + " malformed GitHub Date header")
    months = {
        "Jan": "01", "Feb": "02", "Mar": "03", "Apr": "04",
        "May": "05", "Jun": "06", "Jul": "07", "Aug": "08",
        "Sep": "09", "Oct": "10", "Nov": "11", "Dec": "12",
    }
    month = months.get(parts[2], "")
    if not month or len(parts[3]) != 4 or len(parts[4]) != 8:
        raise gl.vm.UserError(ERROR_EXTERNAL + " malformed GitHub Date header")
    iso = parts[3] + "-" + month + "-" + parts[1].zfill(2) + "T" + parts[4] + "Z"
    return _normalise_iso8601(iso)


def _parse_int(reading, key: str, lo: int, hi: int) -> int:
    if not isinstance(reading, dict):
        raise gl.vm.UserError(ERROR_LLM + " non-dict response")
    raw = reading.get(key)
    if raw is None:
        raw = reading.get(key.replace("_90d", ""))
    if raw is None:
        raw = reading.get("commits")
    try:
        n = int(float(str(raw).strip() or "0"))
    except Exception:
        raise gl.vm.UserError(ERROR_LLM + " bad " + key)
    if n < lo:
        n = lo
    if n > hi:
        n = hi
    return n


def _parse_str(reading, key: str, max_chars: int) -> str:
    if not isinstance(reading, dict):
        return ""
    raw = str(reading.get(key, ""))
    cleaned = "".join(c for c in raw if 32 <= ord(c) <= 126 or c in "\n\t")
    return cleaned.strip()[:max_chars]


def _market_verdict(active_commits_90d: int) -> str:
    """Market-level verdict (kept stable for UI vocabulary)."""
    if active_commits_90d >= MAINTAINED_FLOOR:
        return VERDICT_MAINTAINED
    if active_commits_90d >= STALE_FLOOR:
        return VERDICT_STALE
    return VERDICT_ABANDONED


def _bucket_won(threshold: int, verified: int) -> bool:
    """A bucket's "yes" side wins when verified >= its threshold."""
    return verified >= threshold


def _handle_leader_error(leaders_res, leader_fn) -> bool:
    leader_msg = leaders_res.message if hasattr(leaders_res, "message") else ""
    try:
        leader_fn()
        return False
    except gl.vm.UserError as e:
        vmsg = e.message if hasattr(e, "message") else str(e)
        if vmsg.startswith(ERROR_EXPECTED) or vmsg.startswith(ERROR_EXTERNAL):
            return vmsg == leader_msg
        if vmsg.startswith(ERROR_TRANSIENT) and leader_msg.startswith(ERROR_TRANSIENT):
            return True
        return False
    except Exception:
        return False


@gl.evm.contract_interface
class _Payee:
    class View:
        pass

    class Write:
        pass


# ----------------------------------------------------------------------------
# STORAGE SHAPES
# ----------------------------------------------------------------------------
@allow_storage
@dataclass
class Market:
    """One repo prediction market with multiple outcome buckets."""
    market_id: u32
    repo_url: str
    repo_hash: str                  # sha10 fingerprint for index lookups
    submitter: Address
    status: u8
    created_epoch: u32
    locks_at_epoch: u32             # share trading closes
    resolves_at_epoch: u32          # earliest oracle resolution
    bucket_ids: DynArray[u32]
    verified_commits_90d: u32
    verdict: str
    rationale: str
    resolved_epoch: u32
    settled_epoch: u32
    oracle: Address
    oracle_bond_wei: u256
    total_stake_wei: u256           # sum of stake across all buckets
    protocol_fees_wei: u256
    bounty_pool_wei: u256
    bounty_pool_remaining_wei: u256
    dispute_id: u32
    dispute_open: bool
    window_start_iso: str
    window_end_iso: str
    evidence_digest: str
    evidence_first_sha: str
    evidence_last_sha: str
    challenge_deadline_epoch: u32
    challenge_consumed: bool


@allow_storage
@dataclass
class Bucket:
    """One (threshold, window) outcome bucket inside a market."""
    bucket_id: u32
    market_id: u32
    threshold_n: u32
    window_epochs: u32
    label_tag: str
    status: u8
    # AMM virtual reserves (constant-product).
    amm_x_wei: u256                 # quote side (wei)
    amm_y_shares: u256              # base side (synthetic shares)
    amm_k: u256                     # invariant snapshot at creation
    total_shares_outstanding: u256
    total_wei_in: u256              # real wei collected from buyers
    total_fees_wei: u256
    payout_pool_wei: u256           # set at settlement
    buyer_count: u32
    won: bool
    payout_claimed_wei: u256
    payout_claimed_shares: u256


@allow_storage
@dataclass
class SharePosition:
    """A buyer's outstanding shares in a single bucket."""
    position_id: u32
    bucket_id: u32
    holder: Address
    shares: u256
    wei_in: u256                    # cumulative wei spent (gross of fees)
    fees_paid_wei: u256
    purchases: u32
    claimed: bool
    claimed_wei: u256


@allow_storage
@dataclass
class Bounty:
    """A revival-contributor bounty grant for a specific market."""
    bounty_id: u32
    market_id: u32
    claimant: Address
    amount_wei: u256
    proof: str
    granted_epoch: u32
    status: u8


@allow_storage
@dataclass
class Dispute:
    dispute_id: u32
    market_id: u32
    challenger: Address
    bond_wei: u256
    rationale: str
    opened_epoch: u32
    resolved: bool
    succeeded: bool
    new_verified_commits_90d: u32
    new_verdict: str
    bounty_paid_wei: u256


@allow_storage
@dataclass
class PredictorProfile:
    address: Address
    reputation_score: u32
    markets_participated: u32
    winning_positions: u32
    losing_positions: u32
    total_wei_in: u256
    total_wei_out: u256
    bounties_won: u32
    successful_challenges: u32
    overturned_oracle_calls: u32
    registered_epoch: u32


# ----------------------------------------------------------------------------
# CONTRACT
# ----------------------------------------------------------------------------
class RepoRevival(gl.Contract):
    admin: Address
    current_epoch: u32

    # ID counters.
    next_market_id: u32
    next_bucket_id: u32
    next_position_id: u32
    next_bounty_id: u32
    next_dispute_id: u32

    # Aggregate counters.
    maintained_count: u32
    stale_count: u32
    abandoned_count: u32
    overturned_count: u32
    settled_count: u32
    badge_count: u32

    # Treasury.
    total_protocol_fees_wei: u256
    total_bounties_paid_wei: u256
    total_dispute_bounty_wei: u256
    total_stake_in_motion_wei: u256

    # Primary indexes.
    markets: TreeMap[u32, Market]
    buckets: TreeMap[u32, Bucket]
    positions: TreeMap[u32, SharePosition]
    bounties: TreeMap[u32, Bounty]
    disputes: TreeMap[u32, Dispute]
    profiles: TreeMap[str, PredictorProfile]

    # Reverse indexes.
    bucket_positions: TreeMap[u32, DynArray[u32]]      # bucket_id -> list of positions
    holder_positions: TreeMap[str, DynArray[u32]]      # holder hex -> positions
    market_by_repo: TreeMap[str, u32]                  # repo_hash -> market_id
    market_bounties: TreeMap[u32, DynArray[u32]]
    holder_bounties: TreeMap[str, DynArray[u32]]

    def __init__(self):
        self.admin = gl.message.sender_address
        self.current_epoch = u32(0)
        self.next_market_id = u32(0)
        self.next_bucket_id = u32(0)
        self.next_position_id = u32(0)
        self.next_bounty_id = u32(0)
        self.next_dispute_id = u32(0)
        self.maintained_count = u32(0)
        self.stale_count = u32(0)
        self.abandoned_count = u32(0)
        self.overturned_count = u32(0)
        self.settled_count = u32(0)
        self.badge_count = u32(0)
        self.total_protocol_fees_wei = u256(0)
        self.total_bounties_paid_wei = u256(0)
        self.total_dispute_bounty_wei = u256(0)
        self.total_stake_in_motion_wei = u256(0)

    # ------------------------------------------------------------------------
    # PREDICTOR REGISTRATION
    # ------------------------------------------------------------------------
    @gl.public.write
    def register_predictor(self) -> None:
        addr = gl.message.sender_address
        if addr.as_hex in self.profiles:
            raise gl.vm.UserError(ERROR_EXPECTED + " predictor already registered")
        p = self.profiles.get_or_insert_default(addr.as_hex)
        p.address = addr
        p.reputation_score = u32(INITIAL_REPUTATION)
        p.markets_participated = u32(0)
        p.winning_positions = u32(0)
        p.losing_positions = u32(0)
        p.total_wei_in = u256(0)
        p.total_wei_out = u256(0)
        p.bounties_won = u32(0)
        p.successful_challenges = u32(0)
        p.overturned_oracle_calls = u32(0)
        p.registered_epoch = u32(int(self.current_epoch))

    def _ensure_profile(self, addr: Address) -> PredictorProfile:
        if addr.as_hex not in self.profiles:
            # Auto-register so a first-time buyer doesn't need an extra tx.
            p = self.profiles.get_or_insert_default(addr.as_hex)
            p.address = addr
            p.reputation_score = u32(INITIAL_REPUTATION)
            p.markets_participated = u32(0)
            p.winning_positions = u32(0)
            p.losing_positions = u32(0)
            p.total_wei_in = u256(0)
            p.total_wei_out = u256(0)
            p.bounties_won = u32(0)
            p.successful_challenges = u32(0)
            p.overturned_oracle_calls = u32(0)
            p.registered_epoch = u32(int(self.current_epoch))
        return self.profiles[addr.as_hex]

    # ------------------------------------------------------------------------
    # MARKET CREATION
    # ------------------------------------------------------------------------
    @gl.public.write.payable
    def submit_repo(
        self,
        repo_url: str,
        locks_in_epochs: u32,
        resolves_in_epochs: u32,
        window_start_iso: str,
        window_end_iso: str,
    ) -> u32:
        """Open a prediction market for a GitHub repo with all default buckets."""
        clean_url = _normalise_repo_url(repo_url)
        window_start = _normalise_iso8601(window_start_iso)
        window_end = _normalise_iso8601(window_end_iso)
        if window_end <= window_start:
            raise gl.vm.UserError(ERROR_EXPECTED + " window_end must be after window_start")
        if int(gl.message.value) != 0:
            raise gl.vm.UserError(
                ERROR_EXPECTED + " submit_repo does not accept a bond; resolver posts it"
            )
        repo_hash = _sha10("repo|" + clean_url.lower())
        if repo_hash in self.market_by_repo:
            raise gl.vm.UserError(
                ERROR_EXPECTED + " a market for this repo already exists"
            )
        if int(locks_in_epochs) < MARKET_MIN_DURATION_EPOCHS:
            raise gl.vm.UserError(
                ERROR_EXPECTED + " locks_in_epochs below minimum"
            )
        if int(resolves_in_epochs) <= int(locks_in_epochs):
            raise gl.vm.UserError(
                ERROR_EXPECTED + " resolves_in_epochs must be after locks_in_epochs"
            )

        mid = self.next_market_id
        market = self.markets.get_or_insert_default(mid)
        market.market_id = mid
        market.repo_url = clean_url
        market.repo_hash = repo_hash
        market.submitter = gl.message.sender_address
        market.status = MARKET_OPEN
        market.created_epoch = u32(int(self.current_epoch))
        market.locks_at_epoch = u32(int(self.current_epoch) + int(locks_in_epochs))
        market.resolves_at_epoch = u32(int(self.current_epoch) + int(resolves_in_epochs))
        market.verified_commits_90d = u32(0)
        market.verdict = ""
        market.rationale = ""
        market.resolved_epoch = u32(0)
        market.settled_epoch = u32(0)
        market.oracle_bond_wei = u256(0)
        market.total_stake_wei = u256(0)
        market.protocol_fees_wei = u256(0)
        market.bounty_pool_wei = u256(0)
        market.bounty_pool_remaining_wei = u256(0)
        market.dispute_id = u32(0)
        market.dispute_open = False
        market.window_start_iso = window_start
        market.window_end_iso = window_end
        market.evidence_digest = ""
        market.evidence_first_sha = ""
        market.evidence_last_sha = ""
        market.challenge_deadline_epoch = u32(0)
        market.challenge_consumed = False

        # Open all default buckets.
        for (threshold_n, window_epochs, tag) in DEFAULT_BUCKETS[:MARKET_MAX_BUCKETS]:
            bid = self.next_bucket_id
            bucket = self.buckets.get_or_insert_default(bid)
            bucket.bucket_id = bid
            bucket.market_id = mid
            bucket.threshold_n = u32(threshold_n)
            bucket.window_epochs = u32(int(resolves_in_epochs))
            bucket.label_tag = tag
            bucket.status = BUCKET_OPEN
            bucket.amm_x_wei = u256(AMM_INITIAL_X_WEI)
            bucket.amm_y_shares = u256(AMM_INITIAL_Y_SHARES)
            bucket.amm_k = u256(AMM_INITIAL_X_WEI * AMM_INITIAL_Y_SHARES)
            bucket.total_shares_outstanding = u256(0)
            bucket.total_wei_in = u256(0)
            bucket.total_fees_wei = u256(0)
            bucket.payout_pool_wei = u256(0)
            bucket.buyer_count = u32(0)
            bucket.won = False
            bucket.payout_claimed_wei = u256(0)
            bucket.payout_claimed_shares = u256(0)
            market.bucket_ids.append(bid)
            self.next_bucket_id = u32(int(bid) + 1)

        self.market_by_repo[repo_hash] = mid
        self.next_market_id = u32(int(mid) + 1)
        return mid

    # ------------------------------------------------------------------------
    # BUY SHARES (AMM constant-product)
    # ------------------------------------------------------------------------
    @gl.public.write.payable
    def buy_shares(self, bucket_id: u32) -> dict:
        """Buy bucket shares using a constant-product AMM curve."""
        if bucket_id not in self.buckets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown bucket")
        bucket = self.buckets[bucket_id]
        market = self.markets[bucket.market_id]
        if int(market.status) != int(MARKET_OPEN):
            raise gl.vm.UserError(ERROR_EXPECTED + " market not open")
        if int(self.current_epoch) >= int(market.locks_at_epoch):
            raise gl.vm.UserError(ERROR_EXPECTED + " market locked for trading")
        if int(bucket.status) != int(BUCKET_OPEN):
            raise gl.vm.UserError(ERROR_EXPECTED + " bucket not open")
        addr = gl.message.sender_address
        wei_sent = int(gl.message.value)
        if wei_sent < BUYER_MIN_BUY_WEI:
            raise gl.vm.UserError(ERROR_EXPECTED + " buy amount below minimum")

        # Protocol fee taken off the top.
        fee = (wei_sent * PROTOCOL_FEE_BPS) // 10_000
        net = wei_sent - fee
        if net <= 0:
            raise gl.vm.UserError(ERROR_EXPECTED + " net amount after fee is zero")

        # AMM update: dy = Y - k / (X + dx)
        x = int(bucket.amm_x_wei)
        y = int(bucket.amm_y_shares)
        k = int(bucket.amm_k)
        new_x = x + net
        if new_x <= 0:
            raise gl.vm.UserError(ERROR_EXPECTED + " AMM update overflow")
        new_y = k // new_x
        if new_y >= y:
            raise gl.vm.UserError(ERROR_EXPECTED + " AMM no-shares-delivered")
        delivered_shares = y - new_y
        if delivered_shares <= 0:
            raise gl.vm.UserError(ERROR_EXPECTED + " AMM rounding produced zero shares")

        bucket.amm_x_wei = u256(new_x)
        bucket.amm_y_shares = u256(new_y)
        # k is allowed to drift up by 1 due to integer rounding — that's fine.
        bucket.amm_k = u256(new_x * new_y)
        bucket.total_shares_outstanding = u256(
            int(bucket.total_shares_outstanding) + delivered_shares
        )
        bucket.total_wei_in = u256(int(bucket.total_wei_in) + net)
        bucket.total_fees_wei = u256(int(bucket.total_fees_wei) + fee)

        # Market-level bookkeeping.
        market.total_stake_wei = u256(int(market.total_stake_wei) + net)
        market.protocol_fees_wei = u256(int(market.protocol_fees_wei) + fee)
        self.total_protocol_fees_wei = u256(
            int(self.total_protocol_fees_wei) + fee
        )
        self.total_stake_in_motion_wei = u256(
            int(self.total_stake_in_motion_wei) + net
        )

        # Find existing position for this (bucket, holder) or create one.
        prof = self._ensure_profile(addr)
        existing_pos_id = self._find_position(bucket_id, addr)
        is_new = existing_pos_id is None
        if is_new:
            pos_id = self.next_position_id
            pos = self.positions.get_or_insert_default(pos_id)
            pos.position_id = pos_id
            pos.bucket_id = bucket_id
            pos.holder = addr
            pos.shares = u256(delivered_shares)
            pos.wei_in = u256(net)
            pos.fees_paid_wei = u256(fee)
            pos.purchases = u32(1)
            pos.claimed = False
            pos.claimed_wei = u256(0)
            self.bucket_positions.get_or_insert_default(bucket_id).append(pos_id)
            self.holder_positions.get_or_insert_default(addr.as_hex).append(pos_id)
            bucket.buyer_count = u32(int(bucket.buyer_count) + 1)
            self.next_position_id = u32(int(pos_id) + 1)
            prof.markets_participated = u32(int(prof.markets_participated) + 1)
        else:
            pos = self.positions[existing_pos_id]
            pos.shares = u256(int(pos.shares) + delivered_shares)
            pos.wei_in = u256(int(pos.wei_in) + net)
            pos.fees_paid_wei = u256(int(pos.fees_paid_wei) + fee)
            pos.purchases = u32(int(pos.purchases) + 1)

        prof.total_wei_in = u256(int(prof.total_wei_in) + net)

        return {
            "bucket_id": int(bucket_id),
            "wei_sent": str(wei_sent),
            "fee_wei": str(fee),
            "net_wei": str(net),
            "shares_delivered": int(delivered_shares),
            "amm_x_wei": str(int(bucket.amm_x_wei)),
            "amm_y_shares": str(int(bucket.amm_y_shares)),
            "total_shares_outstanding": str(int(bucket.total_shares_outstanding)),
            "is_new_position": is_new,
        }

    def _find_position(self, bucket_id: u32, holder: Address) -> int:
        if bucket_id not in self.bucket_positions:
            return None
        for pid in self.bucket_positions[bucket_id]:
            pos = self.positions[pid]
            if pos.holder == holder:
                return pid
        return None

    # ------------------------------------------------------------------------
    # PRICE PREVIEW (read-only AMM quote)
    # ------------------------------------------------------------------------
    @gl.public.view
    def quote_buy(self, bucket_id: u32, wei_amount: int) -> dict:
        if bucket_id not in self.buckets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown bucket")
        if wei_amount <= 0:
            raise gl.vm.UserError(ERROR_EXPECTED + " wei_amount must be > 0")
        bucket = self.buckets[bucket_id]
        x = int(bucket.amm_x_wei)
        y = int(bucket.amm_y_shares)
        k = int(bucket.amm_k)
        fee = (int(wei_amount) * PROTOCOL_FEE_BPS) // 10_000
        net = int(wei_amount) - fee
        if net <= 0:
            return {
                "bucket_id": int(bucket_id),
                "wei_in": str(wei_amount),
                "fee_wei": str(fee),
                "net_wei": "0",
                "shares_quoted": 0,
                "marginal_price_wei_per_share": str(0),
            }
        new_x = x + net
        new_y = k // new_x
        shares = y - new_y if new_y < y else 0
        marginal = (net // shares) if shares > 0 else 0
        return {
            "bucket_id": int(bucket_id),
            "wei_in": str(int(wei_amount)),
            "fee_wei": str(fee),
            "net_wei": str(net),
            "shares_quoted": int(shares),
            "marginal_price_wei_per_share": str(marginal),
        }

    # ------------------------------------------------------------------------
    # LOCK MARKET — admin / keeper closes trading at locks_at_epoch
    # ------------------------------------------------------------------------
    @gl.public.write
    def lock_market(self, market_id: u32) -> None:
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        market = self.markets[market_id]
        if int(market.status) != int(MARKET_OPEN):
            raise gl.vm.UserError(ERROR_EXPECTED + " market not open")
        if int(self.current_epoch) < int(market.locks_at_epoch):
            raise gl.vm.UserError(ERROR_EXPECTED + " lock epoch not yet reached")
        market.status = MARKET_LOCKED
        for bid in market.bucket_ids:
            b = self.buckets[bid]
            if int(b.status) == int(BUCKET_OPEN):
                b.status = BUCKET_LOCKED

    # ------------------------------------------------------------------------
    # ORACLE RESOLVE — validators fetch canonical GitHub commit evidence
    # ------------------------------------------------------------------------
    @gl.public.write.payable
    def resolve_market(self, market_id: u32) -> dict:
        """Anyone can act as oracle by staking an ORACLE_BOND_REQUIRED_WEI bond."""
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        market = self.markets[market_id]
        if int(market.status) != int(MARKET_LOCKED):
            raise gl.vm.UserError(ERROR_EXPECTED + " market not locked")
        if int(self.current_epoch) < int(market.resolves_at_epoch):
            raise gl.vm.UserError(
                ERROR_EXPECTED + " resolution epoch not yet reached"
            )
        if int(gl.message.value) < ORACLE_BOND_REQUIRED_WEI:
            raise gl.vm.UserError(
                ERROR_EXPECTED + " oracle bond below minimum"
            )
        outcome = self._github_evidence(
            repo_url=market.repo_url,
            window_start_iso=market.window_start_iso,
            window_end_iso=market.window_end_iso,
        )
        verified = int(outcome["commit_count"])
        rationale = (
            "Canonical GitHub commits in [" + market.window_start_iso + ", "
            + market.window_end_iso + "], digest " + outcome["evidence_digest"]
        )[:MAX_RATIONALE_CHARS]

        market.oracle = gl.message.sender_address
        market.oracle_bond_wei = u256(
            int(market.oracle_bond_wei) + int(gl.message.value)
        )
        self.total_stake_in_motion_wei = u256(
            int(self.total_stake_in_motion_wei) + int(gl.message.value)
        )
        market.verified_commits_90d = u32(verified)
        market.verdict = _market_verdict(verified)
        market.rationale = rationale
        market.evidence_digest = outcome["evidence_digest"]
        market.evidence_first_sha = outcome["first_sha"]
        market.evidence_last_sha = outcome["last_sha"]
        market.status = MARKET_RESOLVED
        market.resolved_epoch = u32(int(self.current_epoch))
        market.challenge_deadline_epoch = u32(
            int(self.current_epoch) + CHALLENGE_PERIOD_EPOCHS
        )
        market.challenge_consumed = False

        # Per-market counter updates.
        if market.verdict == VERDICT_MAINTAINED:
            self.maintained_count = u32(int(self.maintained_count) + 1)
        elif market.verdict == VERDICT_STALE:
            self.stale_count = u32(int(self.stale_count) + 1)
        else:
            self.abandoned_count = u32(int(self.abandoned_count) + 1)

        # Mark buckets as won/lost based on their threshold vs verified.
        for bid in market.bucket_ids:
            b = self.buckets[bid]
            won = _bucket_won(int(b.threshold_n), verified)
            b.won = won
            b.status = BUCKET_WON if won else BUCKET_LOST

        return {
            "market_id": int(market_id),
            "verified_commits_90d": verified,
            "verdict": market.verdict,
            "evidence_digest": market.evidence_digest,
            "buckets_total": len(market.bucket_ids),
            "oracle_bond_wei": str(int(market.oracle_bond_wei)),
        }

    def _github_evidence(
        self, repo_url: str, window_start_iso: str, window_end_iso: str
    ) -> dict:
        def leader_fn() -> dict:
            shas = []
            slug = _repo_slug(repo_url)
            for page in range(1, MAX_GITHUB_PAGES + 1):
                api_url = (
                    "https://api.github.com/repos/" + slug + "/commits"
                    + "?since=" + window_start_iso
                    + "&until=" + window_end_iso
                    + "&per_page=" + str(GITHUB_PAGE_SIZE)
                    + "&page=" + str(page)
                )
                response = gl.nondet.web.get(
                    api_url,
                    headers={
                        "Accept": "application/vnd.github+json",
                        "X-GitHub-Api-Version": "2022-11-28",
                    },
                )
                status = int(response.status)
                if status == 404 or status == 422:
                    raise gl.vm.UserError(
                        ERROR_EXTERNAL + " GitHub rejected repository or window"
                    )
                if status == 403 or status == 429 or status >= 500:
                    raise gl.vm.UserError(
                        ERROR_TRANSIENT + " GitHub API unavailable or rate limited"
                    )
                if status != 200:
                    raise gl.vm.UserError(
                        ERROR_EXTERNAL + " GitHub API returned " + str(status)
                    )
                if page == 1:
                    date_header = None
                    for header_name in response.headers:
                        if str(header_name).lower() == "date":
                            date_header = response.headers[header_name]
                            break
                    if date_header is None:
                        raise gl.vm.UserError(ERROR_EXTERNAL + " GitHub Date header missing")
                    if _http_date_to_iso(date_header) < window_end_iso:
                        raise gl.vm.UserError(
                            ERROR_EXPECTED + " evidence window has not ended"
                        )
                try:
                    rows = json.loads(response.body.decode("utf-8"))
                except Exception:
                    raise gl.vm.UserError(ERROR_EXTERNAL + " invalid GitHub JSON")
                if not isinstance(rows, list):
                    raise gl.vm.UserError(ERROR_EXTERNAL + " invalid GitHub commit list")
                for row in rows:
                    if not isinstance(row, dict):
                        raise gl.vm.UserError(ERROR_EXTERNAL + " malformed GitHub commit")
                    sha = str(row.get("sha", "")).lower()
                    if len(sha) != 40 or any(c not in "0123456789abcdef" for c in sha):
                        raise gl.vm.UserError(ERROR_EXTERNAL + " malformed GitHub SHA")
                    shas.append(sha)
                if len(rows) < GITHUB_PAGE_SIZE:
                    break
                if page == MAX_GITHUB_PAGES:
                    raise gl.vm.UserError(
                        ERROR_EXPECTED + " commit window exceeds evidence page cap"
                    )
            canonical_shas = sorted(set(shas))
            digest = hashlib.sha256(
                (
                    "github|" + slug + "|" + window_start_iso + "|" + window_end_iso
                    + "|" + "|".join(canonical_shas)
                ).encode("utf-8")
            ).hexdigest()
            return {
                "commit_count": len(canonical_shas),
                "evidence_digest": digest,
                "first_sha": canonical_shas[0] if canonical_shas else "",
                "last_sha": canonical_shas[-1] if canonical_shas else "",
            }

        def validator_fn(leaders_res: gl.vm.Result) -> bool:
            if not isinstance(leaders_res, gl.vm.Return):
                return _handle_leader_error(leaders_res, leader_fn)
            mine = leader_fn()
            return leaders_res.calldata == mine

        return gl.vm.run_nondet_unsafe(leader_fn, validator_fn)

    # ------------------------------------------------------------------------
    # SETTLE MARKET — distribute losing-bucket stake to winners + bounty pool
    # ------------------------------------------------------------------------
    @gl.public.write
    def settle_market(self, market_id: u32) -> dict:
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        market = self.markets[market_id]
        if int(market.status) != int(MARKET_RESOLVED):
            raise gl.vm.UserError(ERROR_EXPECTED + " market not in RESOLVED state")
        if market.dispute_open:
            raise gl.vm.UserError(
                ERROR_EXPECTED + " resolve the open dispute before settling"
            )
        if (
            not market.challenge_consumed
            and int(self.current_epoch) <= int(market.challenge_deadline_epoch)
        ):
            raise gl.vm.UserError(ERROR_EXPECTED + " challenge period still open")

        winners_wei = 0
        losers_wei = 0
        winner_bids: list = []
        for bid in market.bucket_ids:
            b = self.buckets[bid]
            if b.won:
                winners_wei += int(b.total_wei_in)
                winner_bids.append(int(bid))
            else:
                losers_wei += int(b.total_wei_in)

        # Distribute the losing stake.
        to_winners = (losers_wei * BOUNTY_SPLIT_TO_WINNERS_BPS) // 10_000
        to_bounty = losers_wei - to_winners  # remainder goes to bounty pool

        # Winners' payout_pool = their own total_wei_in + pro-rata share of to_winners.
        allocated_to_winners = 0
        if winners_wei > 0:
            for index, bid in enumerate(winner_bids):
                w = self.buckets[u32(bid)]
                if index == len(winner_bids) - 1:
                    share = to_winners - allocated_to_winners
                else:
                    share = (to_winners * int(w.total_wei_in)) // winners_wei
                    allocated_to_winners += share
                w.payout_pool_wei = u256(int(w.total_wei_in) + share)
                w.payout_claimed_wei = u256(0)
                w.payout_claimed_shares = u256(0)
        else:
            # No winners at all — every wei goes into the bounty pool.
            to_bounty = losers_wei + winners_wei
            to_winners = 0

        market.bounty_pool_wei = u256(int(market.bounty_pool_wei) + to_bounty)
        market.bounty_pool_remaining_wei = u256(
            int(market.bounty_pool_remaining_wei) + to_bounty
        )
        market.status = MARKET_SETTLED
        market.settled_epoch = u32(int(self.current_epoch))
        self.settled_count = u32(int(self.settled_count) + 1)
        if market.verdict == VERDICT_MAINTAINED:
            self.badge_count = u32(int(self.badge_count) + 1)

        return {
            "market_id": int(market_id),
            "winners_wei_total": str(winners_wei),
            "losers_wei_total": str(losers_wei),
            "to_winners_wei": str(to_winners),
            "to_bounty_pool_wei": str(to_bounty),
            "winning_bucket_count": len(winner_bids),
        }

    # ------------------------------------------------------------------------
    # CLAIM WINNING-SHARE PAYOUT
    # ------------------------------------------------------------------------
    @gl.public.write
    def claim_payout(self, position_id: u32) -> dict:
        if position_id not in self.positions:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown position")
        pos = self.positions[position_id]
        bucket = self.buckets[pos.bucket_id]
        market = self.markets[bucket.market_id]
        if int(market.status) != int(MARKET_SETTLED):
            raise gl.vm.UserError(ERROR_EXPECTED + " market not settled")
        if pos.claimed:
            raise gl.vm.UserError(ERROR_EXPECTED + " position already claimed")
        if not bucket.won:
            # Losing bucket — claim records the loss and zeroes the shares.
            pos.claimed = True
            pos.claimed_wei = u256(0)
            prof = self._ensure_profile(pos.holder)
            prof.losing_positions = u32(int(prof.losing_positions) + 1)
            prof.reputation_score = u32(
                max(0, int(prof.reputation_score) - REP_LOSS_LOSS)
            )
            return {
                "position_id": int(position_id),
                "amount_wei": "0",
                "outcome": "LOST",
            }

        # Winning bucket — payout = (shares / total_shares_outstanding) * pool.
        total_shares = int(bucket.total_shares_outstanding)
        if total_shares <= 0:
            raise gl.vm.UserError(ERROR_EXPECTED + " bucket has no shares outstanding")
        pool = int(bucket.payout_pool_wei)
        already_paid = int(bucket.payout_claimed_wei)
        already_claimed_shares = int(bucket.payout_claimed_shares)
        remaining_shares = total_shares - already_claimed_shares
        if remaining_shares <= 0:
            raise gl.vm.UserError(ERROR_EXPECTED + " payout shares already exhausted")
        if int(pos.shares) == remaining_shares:
            amount = pool - already_paid
        else:
            amount = (int(pos.shares) * pool) // total_shares
        if amount <= 0:
            pos.claimed = True
            pos.claimed_wei = u256(0)
            return {
                "position_id": int(position_id),
                "amount_wei": "0",
                "outcome": "DUST",
            }
        pos.claimed = True
        pos.claimed_wei = u256(amount)
        bucket.payout_claimed_wei = u256(already_paid + amount)
        bucket.payout_claimed_shares = u256(
            already_claimed_shares + int(pos.shares)
        )

        prof = self._ensure_profile(pos.holder)
        prof.winning_positions = u32(int(prof.winning_positions) + 1)
        prof.total_wei_out = u256(int(prof.total_wei_out) + amount)
        prof.reputation_score = u32(
            min(PREDICTOR_REPUTATION_MAX, int(prof.reputation_score) + REP_GAIN_WIN)
        )

        self.total_stake_in_motion_wei = u256(
            max(0, int(self.total_stake_in_motion_wei) - amount)
        )

        _Payee(pos.holder).emit_transfer(value=u256(amount))
        # If this was the last position in a winning bucket, mark CLAIMED.
        all_claimed = True
        for pid in self.bucket_positions[pos.bucket_id]:
            other = self.positions[pid]
            if not other.claimed:
                all_claimed = False
                break
        if all_claimed:
            bucket.status = BUCKET_CLAIMED

        return {
            "position_id": int(position_id),
            "amount_wei": str(amount),
            "outcome": "WON",
        }

    # ------------------------------------------------------------------------
    # REVIVAL BOUNTY — admin grants slice of bounty pool to contributors
    # ------------------------------------------------------------------------
    @gl.public.write
    def grant_revival_bounty(
        self,
        market_id: u32,
        recipient: Address,
        amount_wei: int,
        proof: str,
    ) -> u32:
        """Admin (acting as bounty curator) grants part of the bounty pool."""
        if gl.message.sender_address != self.admin:
            raise gl.vm.UserError(ERROR_EXPECTED + " only admin may grant bounties")
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        market = self.markets[market_id]
        if int(market.status) != int(MARKET_SETTLED):
            raise gl.vm.UserError(
                ERROR_EXPECTED + " bounties only granted after settlement"
            )
        amount = int(amount_wei)
        if amount <= 0:
            raise gl.vm.UserError(ERROR_EXPECTED + " amount must be > 0")
        if amount > int(market.bounty_pool_remaining_wei):
            raise gl.vm.UserError(
                ERROR_EXPECTED + " amount exceeds remaining bounty pool"
            )
        clean_proof = _greybox(proof, MAX_PROOF_CHARS)
        if len(clean_proof) < 30:
            raise gl.vm.UserError(ERROR_EXPECTED + " proof too short")

        recipient_hex = recipient.as_hex
        bid = self.next_bounty_id
        bounty = self.bounties.get_or_insert_default(bid)
        bounty.bounty_id = bid
        bounty.market_id = market_id
        bounty.claimant = recipient
        bounty.amount_wei = u256(amount)
        bounty.proof = clean_proof
        bounty.granted_epoch = u32(int(self.current_epoch))
        bounty.status = BOUNTY_CLAIMED
        market.bounty_pool_remaining_wei = u256(
            int(market.bounty_pool_remaining_wei) - amount
        )
        self.total_bounties_paid_wei = u256(
            int(self.total_bounties_paid_wei) + amount
        )
        idx = self.market_bounties.get_or_insert_default(market_id)
        idx.append(bid)
        if recipient_hex in self.holder_bounties:
            self.holder_bounties[recipient_hex].append(bid)
        else:
            self.holder_bounties.get_or_insert_default(recipient_hex).append(bid)
        # Update predictor profile if recipient is registered.
        if recipient_hex in self.profiles:
            prof = self.profiles[recipient_hex]
            prof.bounties_won = u32(int(prof.bounties_won) + 1)
            prof.total_wei_out = u256(int(prof.total_wei_out) + amount)
        self.total_stake_in_motion_wei = u256(
            max(0, int(self.total_stake_in_motion_wei) - amount)
        )
        _Payee(recipient).emit_transfer(value=u256(amount))
        self.next_bounty_id = u32(int(bid) + 1)
        return bid

    # ------------------------------------------------------------------------
    # DISPUTE / CHALLENGE — whistleblower forces oracle re-run
    # ------------------------------------------------------------------------
    @gl.public.write.payable
    def dispute_resolution(self, market_id: u32, rationale: str) -> u32:
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        market = self.markets[market_id]
        if int(market.status) != int(MARKET_RESOLVED):
            raise gl.vm.UserError(
                ERROR_EXPECTED + " can only dispute a RESOLVED market"
            )
        if market.dispute_open:
            raise gl.vm.UserError(ERROR_EXPECTED + " already under dispute")
        if market.challenge_consumed:
            raise gl.vm.UserError(ERROR_EXPECTED + " challenge already consumed")
        if int(self.current_epoch) > int(market.challenge_deadline_epoch):
            raise gl.vm.UserError(ERROR_EXPECTED + " challenge period closed")
        required = (int(market.total_stake_wei) * DISPUTE_BOND_BPS_OF_MARKET) // 10_000
        if required < DISPUTE_BOND_MIN_WEI:
            required = DISPUTE_BOND_MIN_WEI
        if int(gl.message.value) < required:
            raise gl.vm.UserError(
                ERROR_EXPECTED + " dispute bond below minimum"
            )
        clean = _greybox(rationale, MAX_RATIONALE_CHARS)
        did = self.next_dispute_id
        dispute = self.disputes.get_or_insert_default(did)
        dispute.dispute_id = did
        dispute.market_id = market_id
        dispute.challenger = gl.message.sender_address
        dispute.bond_wei = u256(int(gl.message.value))
        dispute.rationale = clean
        dispute.opened_epoch = u32(int(self.current_epoch))
        dispute.resolved = False
        dispute.succeeded = False
        dispute.new_verified_commits_90d = u32(0)
        dispute.new_verdict = ""
        dispute.bounty_paid_wei = u256(0)
        market.dispute_id = did
        market.dispute_open = True
        market.challenge_consumed = True
        market.status = MARKET_DISPUTED
        self.total_stake_in_motion_wei = u256(
            int(self.total_stake_in_motion_wei) + int(gl.message.value)
        )
        self.next_dispute_id = u32(int(did) + 1)
        return did

    @gl.public.write
    def resolve_dispute(self, dispute_id: u32) -> dict:
        if dispute_id not in self.disputes:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown dispute")
        dispute = self.disputes[dispute_id]
        if dispute.resolved:
            raise gl.vm.UserError(ERROR_EXPECTED + " dispute already resolved")
        market = self.markets[dispute.market_id]
        if int(market.status) != int(MARKET_DISPUTED) or not market.dispute_open:
            raise gl.vm.UserError(ERROR_EXPECTED + " market has no matching open dispute")
        outcome = self._github_evidence(
            market.repo_url, market.window_start_iso, market.window_end_iso
        )
        new_commits = int(outcome["commit_count"])
        new_verdict = _market_verdict(new_commits)

        dispute.new_verified_commits_90d = u32(new_commits)
        dispute.new_verdict = new_verdict
        dispute.resolved = True

        # Materiality test: a dispute SUCCEEDS when the new verdict differs
        # from the original verdict at the market level OR the commit count
        # diverges enough to flip at least one bucket's win/loss.
        flips = 0
        for bid in market.bucket_ids:
            b = self.buckets[bid]
            new_won = _bucket_won(int(b.threshold_n), new_commits)
            if new_won != b.won:
                flips += 1

        succeeded = (new_verdict != market.verdict) or (flips > 0)

        challenger = dispute.challenger
        bond = int(dispute.bond_wei)
        if succeeded:
            dispute.succeeded = True
            old_verdict = market.verdict
            market.verdict = new_verdict
            market.verified_commits_90d = u32(new_commits)
            market.evidence_digest = outcome["evidence_digest"]
            market.evidence_first_sha = outcome["first_sha"]
            market.evidence_last_sha = outcome["last_sha"]
            self.overturned_count = u32(int(self.overturned_count) + 1)
            if old_verdict == VERDICT_MAINTAINED:
                self.maintained_count = u32(max(0, int(self.maintained_count) - 1))
            elif old_verdict == VERDICT_STALE:
                self.stale_count = u32(max(0, int(self.stale_count) - 1))
            else:
                self.abandoned_count = u32(max(0, int(self.abandoned_count) - 1))
            if new_verdict == VERDICT_MAINTAINED:
                self.maintained_count = u32(int(self.maintained_count) + 1)
            elif new_verdict == VERDICT_STALE:
                self.stale_count = u32(int(self.stale_count) + 1)
            else:
                self.abandoned_count = u32(int(self.abandoned_count) + 1)
            # Slash the oracle bond: bounty to challenger + bond refund.
            oracle_bond = int(market.oracle_bond_wei)
            bounty = (oracle_bond * DISPUTE_WIN_BOUNTY_BPS) // 10_000
            if bounty > oracle_bond:
                bounty = oracle_bond
            dispute.bounty_paid_wei = u256(bounty)
            market.oracle_bond_wei = u256(oracle_bond - bounty)
            self.total_dispute_bounty_wei = u256(
                int(self.total_dispute_bounty_wei) + bounty
            )
            # Re-mark buckets per the new verified commit count.
            for bid in market.bucket_ids:
                b = self.buckets[bid]
                new_won = _bucket_won(int(b.threshold_n), new_commits)
                b.won = new_won
                b.status = BUCKET_WON if new_won else BUCKET_LOST
            # Reputation: oracle penalised, challenger rewarded.
            if market.oracle.as_hex in self.profiles:
                op = self.profiles[market.oracle.as_hex]
                op.reputation_score = u32(
                    max(0, int(op.reputation_score) - REP_LOSS_ORACLE_OVERTURN)
                )
                op.overturned_oracle_calls = u32(int(op.overturned_oracle_calls) + 1)
            cp = self._ensure_profile(challenger)
            cp.reputation_score = u32(
                min(PREDICTOR_REPUTATION_MAX, int(cp.reputation_score) + REP_GAIN_WHISTLEBLOWER)
            )
            cp.successful_challenges = u32(int(cp.successful_challenges) + 1)
            market.dispute_open = False
            market.status = MARKET_RESOLVED
            self.total_stake_in_motion_wei = u256(
                max(0, int(self.total_stake_in_motion_wei) - bond - bounty)
            )
            _Payee(challenger).emit_transfer(value=u256(bond + bounty))
            return {
                "dispute_id": int(dispute_id),
                "market_id": int(dispute.market_id),
                "succeeded": True,
                "new_verified_commits": new_commits,
                "new_verdict": new_verdict,
                "bond_returned": str(bond),
                "bounty_paid": str(bounty),
                "flips": flips,
            }

        # Dispute fails: bond is slashed into the bounty pool of the market.
        market.bounty_pool_wei = u256(int(market.bounty_pool_wei) + bond)
        market.bounty_pool_remaining_wei = u256(
            int(market.bounty_pool_remaining_wei) + bond
        )
        market.dispute_open = False
        market.status = MARKET_RESOLVED
        return {
            "dispute_id": int(dispute_id),
            "market_id": int(dispute.market_id),
            "succeeded": False,
            "new_verified_commits": new_commits,
            "previous_verdict": market.verdict,
            "bond_slashed": str(bond),
        }

    # ------------------------------------------------------------------------
    # ORACLE BOND WITHDRAWAL — oracle reclaims unused bond
    # ------------------------------------------------------------------------
    @gl.public.write
    def withdraw_oracle_bond(self, market_id: u32) -> dict:
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        market = self.markets[market_id]
        if int(market.status) != int(MARKET_SETTLED):
            raise gl.vm.UserError(ERROR_EXPECTED + " market must be settled")
        if market.dispute_open:
            raise gl.vm.UserError(ERROR_EXPECTED + " dispute still open")
        if market.oracle != gl.message.sender_address:
            raise gl.vm.UserError(
                ERROR_EXPECTED + " only the oracle of record may withdraw the bond"
            )
        bond = int(market.oracle_bond_wei)
        if bond <= 0:
            raise gl.vm.UserError(ERROR_EXPECTED + " no oracle bond to withdraw")
        market.oracle_bond_wei = u256(0)
        self.total_stake_in_motion_wei = u256(
            max(0, int(self.total_stake_in_motion_wei) - bond)
        )
        _Payee(market.oracle).emit_transfer(value=u256(bond))
        return {
            "market_id": int(market_id),
            "amount_wei": str(bond),
        }

    # ------------------------------------------------------------------------
    # ADMIN / KEEPER
    # ------------------------------------------------------------------------
    @gl.public.write
    def advance_epoch(self) -> int:
        if gl.message.sender_address != self.admin:
            raise gl.vm.UserError(ERROR_EXPECTED + " only admin can advance epoch")
        self.current_epoch = u32(int(self.current_epoch) + 1)
        return int(self.current_epoch)

    @gl.public.write
    def set_admin(self, new_admin: Address) -> None:
        if gl.message.sender_address != self.admin:
            raise gl.vm.UserError(ERROR_EXPECTED + " only admin can rotate admin")
        self.admin = new_admin

    @gl.public.write
    def admin_withdraw_protocol_fees(self, amount_wei: int) -> dict:
        """Admin sweeps accumulated protocol fees to themselves."""
        if gl.message.sender_address != self.admin:
            raise gl.vm.UserError(ERROR_EXPECTED + " only admin can sweep fees")
        amount = int(amount_wei)
        if amount <= 0:
            raise gl.vm.UserError(ERROR_EXPECTED + " amount must be > 0")
        if amount > int(self.total_protocol_fees_wei):
            raise gl.vm.UserError(ERROR_EXPECTED + " amount exceeds accumulated fees")
        self.total_protocol_fees_wei = u256(
            int(self.total_protocol_fees_wei) - amount
        )
        _Payee(self.admin).emit_transfer(value=u256(amount))
        return {"amount_wei": str(amount)}

    # ------------------------------------------------------------------------
    # VIEWS
    # ------------------------------------------------------------------------
    @gl.public.view
    def get_market(self, market_id: u32) -> dict:
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        m = self.markets[market_id]
        return {
            "market_id": int(m.market_id),
            "repo_url": m.repo_url,
            "repo_hash": m.repo_hash,
            "submitter": m.submitter.as_hex,
            "status": int(m.status),
            "created_epoch": int(m.created_epoch),
            "locks_at_epoch": int(m.locks_at_epoch),
            "resolves_at_epoch": int(m.resolves_at_epoch),
            "bucket_ids": [int(x) for x in m.bucket_ids],
            "verified_commits_90d": int(m.verified_commits_90d),
            "verdict": m.verdict,
            "rationale": m.rationale,
            "resolved_epoch": int(m.resolved_epoch),
            "settled_epoch": int(m.settled_epoch),
            "oracle": m.oracle.as_hex if int(m.resolved_epoch) > 0 else "",
            "oracle_bond_wei": str(int(m.oracle_bond_wei)),
            "total_stake_wei": str(int(m.total_stake_wei)),
            "protocol_fees_wei": str(int(m.protocol_fees_wei)),
            "bounty_pool_wei": str(int(m.bounty_pool_wei)),
            "bounty_pool_remaining_wei": str(int(m.bounty_pool_remaining_wei)),
            "dispute_id": int(m.dispute_id),
            "dispute_open": bool(m.dispute_open),
            "window_start_iso": m.window_start_iso,
            "window_end_iso": m.window_end_iso,
            "evidence_digest": m.evidence_digest,
            "evidence_first_sha": m.evidence_first_sha,
            "evidence_last_sha": m.evidence_last_sha,
            "challenge_deadline_epoch": int(m.challenge_deadline_epoch),
            "challenge_consumed": bool(m.challenge_consumed),
        }

    @gl.public.view
    def get_market_by_repo(self, repo_url: str) -> dict:
        normalised = _normalise_repo_url(repo_url)
        repo_hash = _sha10("repo|" + normalised.lower())
        if repo_hash not in self.market_by_repo:
            raise gl.vm.UserError(ERROR_EXPECTED + " no market for this repo")
        return self.get_market(self.market_by_repo[repo_hash])

    @gl.public.view
    def get_bucket(self, bucket_id: u32) -> dict:
        if bucket_id not in self.buckets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown bucket")
        b = self.buckets[bucket_id]
        return {
            "bucket_id": int(b.bucket_id),
            "market_id": int(b.market_id),
            "threshold_n": int(b.threshold_n),
            "window_epochs": int(b.window_epochs),
            "label_tag": b.label_tag,
            "status": int(b.status),
            "amm_x_wei": str(int(b.amm_x_wei)),
            "amm_y_shares": str(int(b.amm_y_shares)),
            "amm_k": str(int(b.amm_k)),
            "total_shares_outstanding": str(int(b.total_shares_outstanding)),
            "total_wei_in": str(int(b.total_wei_in)),
            "total_fees_wei": str(int(b.total_fees_wei)),
            "payout_pool_wei": str(int(b.payout_pool_wei)),
            "buyer_count": int(b.buyer_count),
            "won": bool(b.won),
            "payout_claimed_wei": str(int(b.payout_claimed_wei)),
            "payout_claimed_shares": str(int(b.payout_claimed_shares)),
        }

    @gl.public.view
    def get_position(self, position_id: u32) -> dict:
        if position_id not in self.positions:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown position")
        p = self.positions[position_id]
        return {
            "position_id": int(p.position_id),
            "bucket_id": int(p.bucket_id),
            "holder": p.holder.as_hex,
            "shares": str(int(p.shares)),
            "wei_in": str(int(p.wei_in)),
            "fees_paid_wei": str(int(p.fees_paid_wei)),
            "purchases": int(p.purchases),
            "claimed": bool(p.claimed),
            "claimed_wei": str(int(p.claimed_wei)),
        }

    @gl.public.view
    def get_bounty(self, bounty_id: u32) -> dict:
        if bounty_id not in self.bounties:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown bounty")
        b = self.bounties[bounty_id]
        return {
            "bounty_id": int(b.bounty_id),
            "market_id": int(b.market_id),
            "amount_wei": str(int(b.amount_wei)),
            "proof": b.proof,
            "granted_epoch": int(b.granted_epoch),
            "status": int(b.status),
        }

    @gl.public.view
    def get_dispute(self, dispute_id: u32) -> dict:
        if dispute_id not in self.disputes:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown dispute")
        d = self.disputes[dispute_id]
        return {
            "dispute_id": int(d.dispute_id),
            "market_id": int(d.market_id),
            "challenger": d.challenger.as_hex,
            "bond_wei": str(int(d.bond_wei)),
            "rationale": d.rationale,
            "opened_epoch": int(d.opened_epoch),
            "resolved": bool(d.resolved),
            "succeeded": bool(d.succeeded),
            "new_verified_commits_90d": int(d.new_verified_commits_90d),
            "new_verdict": d.new_verdict,
            "bounty_paid_wei": str(int(d.bounty_paid_wei)),
        }

    @gl.public.view
    def get_predictor_profile(self, addr_hex: str) -> dict:
        if addr_hex not in self.profiles:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown predictor")
        p = self.profiles[addr_hex]
        return {
            "address": p.address.as_hex,
            "reputation_score": int(p.reputation_score),
            "markets_participated": int(p.markets_participated),
            "winning_positions": int(p.winning_positions),
            "losing_positions": int(p.losing_positions),
            "total_wei_in": str(int(p.total_wei_in)),
            "total_wei_out": str(int(p.total_wei_out)),
            "bounties_won": int(p.bounties_won),
            "successful_challenges": int(p.successful_challenges),
            "overturned_oracle_calls": int(p.overturned_oracle_calls),
            "registered_epoch": int(p.registered_epoch),
        }

    @gl.public.view
    def list_markets(self) -> list:
        return [int(x) for x in self.markets.keys()]

    @gl.public.view
    def list_buckets_for_market(self, market_id: u32) -> list:
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        return [int(x) for x in self.markets[market_id].bucket_ids]

    @gl.public.view
    def list_positions_for_bucket(self, bucket_id: u32) -> list:
        if bucket_id not in self.bucket_positions:
            return []
        return [int(x) for x in self.bucket_positions[bucket_id]]

    @gl.public.view
    def list_positions_of(self, holder_hex: str) -> list:
        if holder_hex not in self.holder_positions:
            return []
        return [int(x) for x in self.holder_positions[holder_hex]]

    @gl.public.view
    def list_bounties_for_market(self, market_id: u32) -> list:
        if market_id not in self.market_bounties:
            return []
        return [int(x) for x in self.market_bounties[market_id]]

    @gl.public.view
    def list_bounties_of(self, holder_hex: str) -> list:
        if holder_hex not in self.holder_bounties:
            return []
        return [int(x) for x in self.holder_bounties[holder_hex]]

    @gl.public.view
    def list_disputes(self) -> list:
        return [int(x) for x in self.disputes.keys()]

    @gl.public.view
    def list_predictors(self) -> list:
        return [h for h in self.profiles.keys()]

    @gl.public.view
    def get_global_stats(self) -> dict:
        return {
            "admin": self.admin.as_hex,
            "current_epoch": int(self.current_epoch),
            "next_market_id": int(self.next_market_id),
            "next_bucket_id": int(self.next_bucket_id),
            "next_position_id": int(self.next_position_id),
            "next_bounty_id": int(self.next_bounty_id),
            "next_dispute_id": int(self.next_dispute_id),
            "maintained_count": int(self.maintained_count),
            "stale_count": int(self.stale_count),
            "abandoned_count": int(self.abandoned_count),
            "overturned_count": int(self.overturned_count),
            "settled_count": int(self.settled_count),
            "badge_count": int(self.badge_count),
            "total_protocol_fees_wei": str(int(self.total_protocol_fees_wei)),
            "total_bounties_paid_wei": str(int(self.total_bounties_paid_wei)),
            "total_dispute_bounty_wei": str(int(self.total_dispute_bounty_wei)),
            "total_stake_in_motion_wei": str(int(self.total_stake_in_motion_wei)),
        }

    @gl.public.view
    def get_market_book(self, market_id: u32) -> dict:
        """Full order-book snapshot of a market — buckets + their AMM state."""
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        m = self.markets[market_id]
        buckets: list = []
        for bid in m.bucket_ids:
            b = self.buckets[bid]
            x = int(b.amm_x_wei)
            y = int(b.amm_y_shares)
            marginal_price = (x // y) if y > 0 else 0
            implied_yes_prob_bps = 0
            if int(b.total_wei_in) > 0:
                # crude implied-prob: marginal_price normalised by initial price
                init_price = AMM_INITIAL_X_WEI // AMM_INITIAL_Y_SHARES
                if init_price > 0:
                    implied_yes_prob_bps = min(
                        10_000, (marginal_price * 10_000) // (init_price * 2)
                    )
            buckets.append({
                "bucket_id": int(bid),
                "threshold_n": int(b.threshold_n),
                "window_epochs": int(b.window_epochs),
                "label_tag": b.label_tag,
                "status": int(b.status),
                "amm_x_wei": str(x),
                "amm_y_shares": str(y),
                "total_shares_outstanding": str(int(b.total_shares_outstanding)),
                "total_wei_in": str(int(b.total_wei_in)),
                "buyer_count": int(b.buyer_count),
                "marginal_price_wei_per_share": str(marginal_price),
                "implied_yes_prob_bps": int(implied_yes_prob_bps),
                "won": bool(b.won),
                "payout_pool_wei": str(int(b.payout_pool_wei)),
            })
        return {
            "market_id": int(market_id),
            "repo_url": m.repo_url,
            "status": int(m.status),
            "verdict": m.verdict,
            "verified_commits_90d": int(m.verified_commits_90d),
            "locks_at_epoch": int(m.locks_at_epoch),
            "resolves_at_epoch": int(m.resolves_at_epoch),
            "current_epoch": int(self.current_epoch),
            "buckets": buckets,
        }

    @gl.public.view
    def get_market_summary(self, market_id: u32) -> dict:
        """Aggregate UI summary — status histograms + totals + leaderboards."""
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        m = self.markets[market_id]
        bucket_count = len(m.bucket_ids)
        winning_buckets = 0
        losing_buckets = 0
        total_buyers = 0
        unique_holders_set: list = []
        total_payout_pool = 0
        for bid in m.bucket_ids:
            b = self.buckets[bid]
            if int(b.status) in (int(BUCKET_WON), int(BUCKET_CLAIMED)):
                winning_buckets += 1
                total_payout_pool += int(b.payout_pool_wei)
            elif int(b.status) == int(BUCKET_LOST):
                losing_buckets += 1
            total_buyers += int(b.buyer_count)
            if bid in self.bucket_positions:
                for pid in self.bucket_positions[bid]:
                    holder = self.positions[pid].holder.as_hex
                    if holder not in unique_holders_set:
                        unique_holders_set.append(holder)
        return {
            "market_id": int(market_id),
            "status": int(m.status),
            "verdict": m.verdict,
            "verified_commits_90d": int(m.verified_commits_90d),
            "bucket_count": bucket_count,
            "winning_buckets": winning_buckets,
            "losing_buckets": losing_buckets,
            "total_buyers": total_buyers,
            "unique_holders": len(unique_holders_set),
            "total_stake_wei": str(int(m.total_stake_wei)),
            "total_payout_pool_wei": str(total_payout_pool),
            "bounty_pool_remaining_wei": str(int(m.bounty_pool_remaining_wei)),
            "protocol_fees_wei": str(int(m.protocol_fees_wei)),
            "oracle_bond_wei": str(int(m.oracle_bond_wei)),
        }

    @gl.public.view
    def get_holder_market_position(
        self, market_id: u32, holder_hex: str
    ) -> dict:
        """Aggregate a holder's positions across all buckets of a single market."""
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        m = self.markets[market_id]
        total_shares = 0
        total_wei_in = 0
        positions_info: list = []
        for bid in m.bucket_ids:
            if bid not in self.bucket_positions:
                continue
            for pid in self.bucket_positions[bid]:
                pos = self.positions[pid]
                if pos.holder.as_hex == holder_hex:
                    total_shares += int(pos.shares)
                    total_wei_in += int(pos.wei_in)
                    positions_info.append({
                        "position_id": int(pid),
                        "bucket_id": int(bid),
                        "shares": str(int(pos.shares)),
                        "wei_in": str(int(pos.wei_in)),
                        "claimed": bool(pos.claimed),
                        "claimed_wei": str(int(pos.claimed_wei)),
                    })
        return {
            "market_id": int(market_id),
            "holder": holder_hex,
            "total_shares_held": str(total_shares),
            "total_wei_in": str(total_wei_in),
            "position_count": len(positions_info),
            "positions": positions_info,
        }

    @gl.public.view
    def get_leaderboard(self, top_n: int) -> list:
        """Top-N predictors by reputation score."""
        if top_n <= 0:
            return []
        if top_n > 100:
            top_n = 100
        snapshot: list = []
        for h in self.profiles.keys():
            p = self.profiles[h]
            snapshot.append((int(p.reputation_score), h))
        for i in range(1, len(snapshot)):
            cur = snapshot[i]
            j = i - 1
            while j >= 0 and snapshot[j][0] < cur[0]:
                snapshot[j + 1] = snapshot[j]
                j -= 1
            snapshot[j + 1] = cur
        out: list = []
        for rep, h in snapshot[:top_n]:
            prof = self.profiles[h]
            out.append({
                "address": h,
                "reputation_score": rep,
                "markets_participated": int(prof.markets_participated),
                "winning_positions": int(prof.winning_positions),
                "losing_positions": int(prof.losing_positions),
                "successful_challenges": int(prof.successful_challenges),
                "total_wei_out": str(int(prof.total_wei_out)),
            })
        return out

    @gl.public.view
    def get_constants(self) -> dict:
        return {
            "MAINTAINED_FLOOR": MAINTAINED_FLOOR,
            "STALE_FLOOR": STALE_FLOOR,
            "COMMITS_MAX": COMMITS_MAX,
            "MAX_GITHUB_PAGES": MAX_GITHUB_PAGES,
            "AMM_INITIAL_X_WEI": str(AMM_INITIAL_X_WEI),
            "AMM_INITIAL_Y_SHARES": AMM_INITIAL_Y_SHARES,
            "PROTOCOL_FEE_BPS": PROTOCOL_FEE_BPS,
            "BUYER_MIN_BUY_WEI": str(BUYER_MIN_BUY_WEI),
            "BOUNTY_SPLIT_TO_WINNERS_BPS": BOUNTY_SPLIT_TO_WINNERS_BPS,
            "BOUNTY_SPLIT_TO_BOUNTY_BPS": BOUNTY_SPLIT_TO_BOUNTY_BPS,
            "DISPUTE_BOND_BPS_OF_MARKET": DISPUTE_BOND_BPS_OF_MARKET,
            "DISPUTE_BOND_MIN_WEI": str(DISPUTE_BOND_MIN_WEI),
            "DISPUTE_WIN_BOUNTY_BPS": DISPUTE_WIN_BOUNTY_BPS,
            "ORACLE_BOND_REQUIRED_WEI": str(ORACLE_BOND_REQUIRED_WEI),
            "CHALLENGE_PERIOD_EPOCHS": CHALLENGE_PERIOD_EPOCHS,
            "PREDICTOR_REPUTATION_MAX": PREDICTOR_REPUTATION_MAX,
            "INITIAL_REPUTATION": INITIAL_REPUTATION,
            "REP_GAIN_WIN": REP_GAIN_WIN,
            "REP_LOSS_LOSS": REP_LOSS_LOSS,
            "REP_GAIN_WHISTLEBLOWER": REP_GAIN_WHISTLEBLOWER,
            "REP_LOSS_ORACLE_OVERTURN": REP_LOSS_ORACLE_OVERTURN,
            "MARKET_MIN_DURATION_EPOCHS": MARKET_MIN_DURATION_EPOCHS,
            "MARKET_MAX_BUCKETS": MARKET_MAX_BUCKETS,
            "DEFAULT_BUCKETS": [
                {"threshold_n": t, "window_epochs": w, "label_tag": tag}
                for (t, w, tag) in DEFAULT_BUCKETS
            ],
        }

    @gl.public.view
    def get_counts(self) -> str:
        return (
            str(int(self.next_market_id)) + "||"
            + str(int(self.next_bucket_id)) + "||"
            + str(int(self.next_position_id)) + "||"
            + str(int(self.next_dispute_id)) + "||"
            + str(int(self.maintained_count)) + "||"
            + str(int(self.stale_count)) + "||"
            + str(int(self.abandoned_count)) + "||"
            + str(int(self.overturned_count)) + "||"
            + str(int(self.settled_count)) + "||"
            + str(int(self.current_epoch)) + "||"
            + str(int(self.total_protocol_fees_wei)) + "||"
            + str(int(self.total_bounties_paid_wei))
        )

    @gl.public.view
    def get_bucket_analytics(self, bucket_id: u32) -> dict:
        """Per-bucket cumulative analytics: depth, fees, holder stats, payouts."""
        if bucket_id not in self.buckets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown bucket")
        b = self.buckets[bucket_id]
        positions_count = 0
        avg_position_shares = 0
        avg_position_wei_in = 0
        max_position_shares = 0
        max_position_wei_in = 0
        total_claimed_wei = 0
        if bucket_id in self.bucket_positions:
            sum_shares = 0
            sum_wei = 0
            for pid in self.bucket_positions[bucket_id]:
                pos = self.positions[pid]
                positions_count += 1
                shares = int(pos.shares)
                wei_in = int(pos.wei_in)
                claimed = int(pos.claimed_wei)
                sum_shares += shares
                sum_wei += wei_in
                total_claimed_wei += claimed
                if shares > max_position_shares:
                    max_position_shares = shares
                if wei_in > max_position_wei_in:
                    max_position_wei_in = wei_in
            if positions_count > 0:
                avg_position_shares = sum_shares // positions_count
                avg_position_wei_in = sum_wei // positions_count
        x = int(b.amm_x_wei)
        y = int(b.amm_y_shares)
        marginal_price = (x // y) if y > 0 else 0
        return {
            "bucket_id": int(bucket_id),
            "market_id": int(b.market_id),
            "status": int(b.status),
            "threshold_n": int(b.threshold_n),
            "window_epochs": int(b.window_epochs),
            "label_tag": b.label_tag,
            "positions_count": positions_count,
            "avg_position_shares": int(avg_position_shares),
            "avg_position_wei_in": str(int(avg_position_wei_in)),
            "max_position_shares": int(max_position_shares),
            "max_position_wei_in": str(int(max_position_wei_in)),
            "total_shares_outstanding": str(int(b.total_shares_outstanding)),
            "total_wei_in": str(int(b.total_wei_in)),
            "total_fees_wei": str(int(b.total_fees_wei)),
            "marginal_price_wei_per_share": str(marginal_price),
            "payout_pool_wei": str(int(b.payout_pool_wei)),
            "total_claimed_wei": str(total_claimed_wei),
            "won": bool(b.won),
        }

    @gl.public.view
    def get_holder_portfolio(self, holder_hex: str) -> dict:
        """Aggregate every position the holder owns across every market."""
        if holder_hex not in self.holder_positions:
            return {
                "holder": holder_hex,
                "position_count": 0,
                "markets_touched": [],
                "total_shares_held": "0",
                "total_wei_in": "0",
                "total_claimed_wei": "0",
                "winning_position_count": 0,
                "losing_position_count": 0,
                "unclaimed_count": 0,
            }
        position_ids = [int(x) for x in self.holder_positions[holder_hex]]
        markets_touched: list = []
        total_shares = 0
        total_wei_in = 0
        total_claimed_wei = 0
        winning_count = 0
        losing_count = 0
        unclaimed_count = 0
        position_details: list = []
        for pid in position_ids:
            pos = self.positions[u32(pid)]
            bucket = self.buckets[pos.bucket_id]
            market = self.markets[bucket.market_id]
            mid = int(market.market_id)
            if mid not in markets_touched:
                markets_touched.append(mid)
            total_shares += int(pos.shares)
            total_wei_in += int(pos.wei_in)
            total_claimed_wei += int(pos.claimed_wei)
            if not pos.claimed:
                unclaimed_count += 1
            if bucket.won:
                winning_count += 1
            elif int(market.status) == int(MARKET_SETTLED):
                losing_count += 1
            position_details.append({
                "position_id": pid,
                "bucket_id": int(pos.bucket_id),
                "market_id": mid,
                "shares": str(int(pos.shares)),
                "wei_in": str(int(pos.wei_in)),
                "claimed": bool(pos.claimed),
                "claimed_wei": str(int(pos.claimed_wei)),
                "bucket_won": bool(bucket.won),
                "market_status": int(market.status),
            })
        return {
            "holder": holder_hex,
            "position_count": len(position_ids),
            "markets_touched": markets_touched,
            "total_shares_held": str(total_shares),
            "total_wei_in": str(total_wei_in),
            "total_claimed_wei": str(total_claimed_wei),
            "winning_position_count": winning_count,
            "losing_position_count": losing_count,
            "unclaimed_count": unclaimed_count,
            "positions": position_details,
        }

    @gl.public.view
    def get_amm_curve_quote(self, bucket_id: u32, sample_count: int) -> list:
        """Sample the AMM curve at uniformly spaced wei amounts (UI charting helper)."""
        if bucket_id not in self.buckets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown bucket")
        if sample_count <= 0:
            return []
        if sample_count > 16:
            sample_count = 16
        b = self.buckets[bucket_id]
        x = int(b.amm_x_wei)
        y = int(b.amm_y_shares)
        k = int(b.amm_k)
        samples: list = []
        # Sample 1x, 2x, ... sample_count x BUYER_MIN_BUY_WEI.
        for i in range(1, sample_count + 1):
            wei_amount = BUYER_MIN_BUY_WEI * i
            fee = (wei_amount * PROTOCOL_FEE_BPS) // 10_000
            net = wei_amount - fee
            if net <= 0:
                samples.append({
                    "wei_in": str(wei_amount),
                    "fee_wei": str(fee),
                    "shares_quoted": 0,
                    "marginal_price_wei_per_share": str(0),
                })
                continue
            new_x = x + net
            new_y = k // new_x
            shares = max(0, y - new_y)
            marginal = (net // shares) if shares > 0 else 0
            samples.append({
                "wei_in": str(wei_amount),
                "fee_wei": str(fee),
                "net_wei": str(net),
                "shares_quoted": int(shares),
                "marginal_price_wei_per_share": str(marginal),
            })
        return samples

    @gl.public.view
    def get_market_timing(self, market_id: u32) -> dict:
        """Time-window helper: how many epochs to lock / resolution / dispute window."""
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        m = self.markets[market_id]
        cur = int(self.current_epoch)
        to_lock = max(0, int(m.locks_at_epoch) - cur)
        to_resolve = max(0, int(m.resolves_at_epoch) - cur)
        return {
            "market_id": int(market_id),
            "current_epoch": cur,
            "locks_at_epoch": int(m.locks_at_epoch),
            "resolves_at_epoch": int(m.resolves_at_epoch),
            "epochs_to_lock": to_lock,
            "epochs_to_resolve": to_resolve,
            "status": int(m.status),
            "resolved_epoch": int(m.resolved_epoch),
            "settled_epoch": int(m.settled_epoch),
        }

    @gl.public.view
    def get_market_payouts_table(self, market_id: u32) -> list:
        """Per-bucket projected payout for each holder if settled now."""
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        m = self.markets[market_id]
        out: list = []
        for bid in m.bucket_ids:
            bucket = self.buckets[bid]
            total_shares = int(bucket.total_shares_outstanding)
            payout_pool = int(bucket.payout_pool_wei)
            holders: list = []
            if bid in self.bucket_positions:
                for pid in self.bucket_positions[bid]:
                    pos = self.positions[pid]
                    expected_payout = 0
                    if bucket.won and total_shares > 0 and payout_pool > 0:
                        expected_payout = (int(pos.shares) * payout_pool) // total_shares
                    holders.append({
                        "position_id": int(pid),
                        "holder": pos.holder.as_hex,
                        "shares": str(int(pos.shares)),
                        "expected_payout_wei": str(expected_payout),
                        "claimed": bool(pos.claimed),
                    })
            out.append({
                "bucket_id": int(bid),
                "threshold_n": int(bucket.threshold_n),
                "window_epochs": int(bucket.window_epochs),
                "label_tag": bucket.label_tag,
                "won": bool(bucket.won),
                "payout_pool_wei": str(payout_pool),
                "holders": holders,
            })
        return out

    @gl.public.view
    def get_bucket_holders(self, bucket_id: u32) -> list:
        """List every holder of a bucket with their per-holder aggregates."""
        if bucket_id not in self.buckets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown bucket")
        if bucket_id not in self.bucket_positions:
            return []
        out: list = []
        for pid in self.bucket_positions[bucket_id]:
            pos = self.positions[pid]
            out.append({
                "position_id": int(pid),
                "holder": pos.holder.as_hex,
                "shares": str(int(pos.shares)),
                "wei_in": str(int(pos.wei_in)),
                "purchases": int(pos.purchases),
                "claimed": bool(pos.claimed),
                "claimed_wei": str(int(pos.claimed_wei)),
            })
        return out

    @gl.public.view
    def get_holders_overview(self) -> dict:
        """Network-wide stats: predictor count, total volume, average reputation."""
        predictor_count = 0
        rep_total = 0
        wei_in_total = 0
        wei_out_total = 0
        winning_total = 0
        losing_total = 0
        for h in self.profiles.keys():
            p = self.profiles[h]
            predictor_count += 1
            rep_total += int(p.reputation_score)
            wei_in_total += int(p.total_wei_in)
            wei_out_total += int(p.total_wei_out)
            winning_total += int(p.winning_positions)
            losing_total += int(p.losing_positions)
        avg_rep = (rep_total // predictor_count) if predictor_count > 0 else 0
        return {
            "predictor_count": predictor_count,
            "avg_reputation": avg_rep,
            "total_wei_in": str(wei_in_total),
            "total_wei_out": str(wei_out_total),
            "winning_positions_total": winning_total,
            "losing_positions_total": losing_total,
        }

    @gl.public.view
    def get_repo_market_history(self, repo_url: str) -> dict:
        """Lookup helper: given a repo url, return its market + verdict history."""
        normalised = _normalise_repo_url(repo_url)
        repo_hash = _sha10("repo|" + normalised.lower())
        if repo_hash not in self.market_by_repo:
            return {
                "repo_url": normalised,
                "exists": False,
            }
        mid = self.market_by_repo[repo_hash]
        m = self.markets[mid]
        return {
            "repo_url": normalised,
            "exists": True,
            "market_id": int(mid),
            "status": int(m.status),
            "verdict": m.verdict,
            "verified_commits_90d": int(m.verified_commits_90d),
            "resolved_epoch": int(m.resolved_epoch),
            "settled_epoch": int(m.settled_epoch),
            "rationale": m.rationale,
        }

    @gl.public.view
    def list_settled_markets(self) -> list:
        """List every market that has reached the SETTLED status."""
        out: list = []
        for mid in self.markets.keys():
            if int(self.markets[mid].status) == int(MARKET_SETTLED):
                out.append(int(mid))
        return out

    @gl.public.view
    def list_open_markets(self) -> list:
        """List every market currently open for trading."""
        out: list = []
        for mid in self.markets.keys():
            if int(self.markets[mid].status) == int(MARKET_OPEN):
                out.append(int(mid))
        return out

    @gl.public.view
    def list_disputed_markets(self) -> list:
        out: list = []
        for mid in self.markets.keys():
            m = self.markets[mid]
            if bool(m.dispute_open):
                out.append(int(mid))
        return out

    @gl.public.view
    def get_bounty_stats(self) -> dict:
        """Bounty-pool wide stats: total granted, total per market avg."""
        total_market_bounty_pool_wei = 0
        total_market_bounty_remaining_wei = 0
        active_market_count = 0
        for mid in self.markets.keys():
            m = self.markets[mid]
            total_market_bounty_pool_wei += int(m.bounty_pool_wei)
            total_market_bounty_remaining_wei += int(m.bounty_pool_remaining_wei)
            if int(m.bounty_pool_remaining_wei) > 0:
                active_market_count += 1
        return {
            "total_bounties_paid_wei": str(int(self.total_bounties_paid_wei)),
            "total_dispute_bounty_wei": str(int(self.total_dispute_bounty_wei)),
            "total_market_bounty_pool_wei": str(total_market_bounty_pool_wei),
            "total_market_bounty_remaining_wei": str(total_market_bounty_remaining_wei),
            "markets_with_active_bounty": active_market_count,
        }

    @gl.public.view
    def predict_settle_outcome(self, market_id: u32, hypothetical_commits: int) -> dict:
        """Read-only what-if: if the oracle returned N commits, who would win?"""
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        m = self.markets[market_id]
        verified = max(0, min(COMMITS_MAX, int(hypothetical_commits)))
        verdict = _market_verdict(verified)
        winning_buckets: list = []
        losing_buckets: list = []
        winners_wei_total = 0
        losers_wei_total = 0
        for bid in m.bucket_ids:
            b = self.buckets[bid]
            if _bucket_won(int(b.threshold_n), verified):
                winning_buckets.append({
                    "bucket_id": int(bid),
                    "threshold_n": int(b.threshold_n),
                    "label_tag": b.label_tag,
                    "total_wei_in": str(int(b.total_wei_in)),
                })
                winners_wei_total += int(b.total_wei_in)
            else:
                losing_buckets.append({
                    "bucket_id": int(bid),
                    "threshold_n": int(b.threshold_n),
                    "label_tag": b.label_tag,
                    "total_wei_in": str(int(b.total_wei_in)),
                })
                losers_wei_total += int(b.total_wei_in)
        to_winners = (losers_wei_total * BOUNTY_SPLIT_TO_WINNERS_BPS) // 10_000
        to_bounty = losers_wei_total - to_winners
        return {
            "market_id": int(market_id),
            "hypothetical_commits": verified,
            "predicted_verdict": verdict,
            "winning_buckets": winning_buckets,
            "losing_buckets": losing_buckets,
            "winners_wei_total": str(winners_wei_total),
            "losers_wei_total": str(losers_wei_total),
            "to_winners_wei": str(to_winners),
            "to_bounty_wei": str(to_bounty),
        }

    @gl.public.view
    def get_oracle_history(self, oracle_hex: str) -> dict:
        """Every market this oracle resolved, with success/overturn rates."""
        oracle_markets: list = []
        overturned = 0
        successful = 0
        for mid in self.markets.keys():
            m = self.markets[mid]
            if int(m.resolved_epoch) > 0 and m.oracle.as_hex == oracle_hex:
                is_overturned = m.verdict == VERDICT_OVERTURNED
                if is_overturned:
                    overturned += 1
                else:
                    successful += 1
                oracle_markets.append({
                    "market_id": int(mid),
                    "verdict": m.verdict,
                    "verified_commits_90d": int(m.verified_commits_90d),
                    "resolved_epoch": int(m.resolved_epoch),
                    "settled_epoch": int(m.settled_epoch),
                    "overturned": is_overturned,
                })
        total = overturned + successful
        success_bps = 0
        if total > 0:
            success_bps = (successful * 10_000) // total
        return {
            "oracle": oracle_hex,
            "markets_resolved": total,
            "successful": successful,
            "overturned": overturned,
            "success_rate_bps": success_bps,
            "history": oracle_markets,
        }

    @gl.public.view
    def get_market_amm_state(self, market_id: u32) -> dict:
        """Compact AMM snapshot per bucket — used for a tight UI bar chart."""
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        m = self.markets[market_id]
        rows: list = []
        total_x_wei = 0
        total_y_shares = 0
        for bid in m.bucket_ids:
            b = self.buckets[bid]
            x = int(b.amm_x_wei)
            y = int(b.amm_y_shares)
            marginal_price = (x // y) if y > 0 else 0
            rows.append({
                "bucket_id": int(bid),
                "label_tag": b.label_tag,
                "threshold_n": int(b.threshold_n),
                "amm_x_wei": str(x),
                "amm_y_shares": str(y),
                "amm_marginal_price_wei_per_share": str(marginal_price),
                "total_shares_outstanding": str(int(b.total_shares_outstanding)),
                "buyer_count": int(b.buyer_count),
            })
            total_x_wei += x
            total_y_shares += y
        return {
            "market_id": int(market_id),
            "status": int(m.status),
            "current_epoch": int(self.current_epoch),
            "buckets": rows,
            "total_x_wei": str(total_x_wei),
            "total_y_shares": str(total_y_shares),
        }

    @gl.public.view
    def get_dispute_for_market(self, market_id: u32) -> dict:
        if market_id not in self.markets:
            raise gl.vm.UserError(ERROR_EXPECTED + " unknown market")
        m = self.markets[market_id]
        if not m.dispute_open and int(m.dispute_id) == 0 and int(m.resolved_epoch) == 0:
            return {"has_dispute": False, "market_id": int(market_id)}
        if int(m.dispute_id) not in self.disputes:
            return {"has_dispute": False, "market_id": int(market_id)}
        d = self.disputes[m.dispute_id]
        return {
            "has_dispute": True,
            "dispute_id": int(d.dispute_id),
            "market_id": int(market_id),
            "challenger": d.challenger.as_hex,
            "bond_wei": str(int(d.bond_wei)),
            "rationale": d.rationale,
            "opened_epoch": int(d.opened_epoch),
            "resolved": bool(d.resolved),
            "succeeded": bool(d.succeeded),
            "new_verified_commits_90d": int(d.new_verified_commits_90d),
            "new_verdict": d.new_verdict,
            "bounty_paid_wei": str(int(d.bounty_paid_wei)),
        }
