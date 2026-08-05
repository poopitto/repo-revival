import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { useAccount } from "wagmi";
import {
  ArrowsClockwise,
  GearSix,
  Plus,
  Lock,
  Gavel,
  Scales,
  CurrencyCircleDollar,
  ShieldWarning,
} from "@phosphor-icons/react";
import * as svc from "./contractService";
import {
  MARKET_STATUS,
  BUCKET_STATUS,
  type MarketView,
  type MarketBook,
  type BookBucket,
  type CurveSample,
  type DisputeView,
  type HolderPortfolio,
  type OracleHistory,
  type LeaderboardEntry,
  type GlobalStats,
  type BountyStats,
  type BountyView,
  type MarketTiming,
  type SettleSimulation,
  type HoldersOverview,
  type Counts,
  type MarketAmmState,
  type PayoutBucket,
  type BucketHolder,
  type HolderMarketPosition,
  type RepoMarketHistory,
  weiToGen,
  genToWei,
} from "./contractService";

type Hex = `0x${string}`;

// ----------------------------------------------------------------------------
// HELPERS
// ----------------------------------------------------------------------------
const shortAddr = (a: string) => (a && a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a || "—");
const bpsToPct = (bps: number) => (bps / 100).toFixed(2);
const statusLabel = (s: number) => MARKET_STATUS[s] ?? `S${s}`;
const bucketLabel = (s: number) => BUCKET_STATUS[s] ?? `S${s}`;

function statusPillClass(s: number): string {
  return (
    ["pill-open", "pill-locked", "pill-resolved", "pill-disputed", "pill-settled", "pill-overturned"][s] ??
    "pill-locked"
  );
}

// ----------------------------------------------------------------------------
// MINI AMM CURVE — 1px SVG line, no fill, X=wei Y=shares
// ----------------------------------------------------------------------------
function MiniCurve({ samples, marginal }: { samples: CurveSample[]; marginal: string }) {
  const W = 100;
  const H = 52;
  if (samples.length < 2) {
    return (
      <div className="curve-cell">
        <svg className="curve-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" />
        <div className="curve-axis">
          <span>wei ?</span>
          <span>no depth yet</span>
        </div>
      </div>
    );
  }
  const xs = samples.map((s) => Number(s.weiIn));
  const ys = samples.map((s) => s.sharesQuoted);
  const maxX = Math.max(...xs, 1);
  const maxY = Math.max(...ys, 1);
  const pts = samples
    .map((s) => {
      const px = (Number(s.weiIn) / maxX) * (W - 2) + 1;
      const py = H - 2 - (s.sharesQuoted / maxY) * (H - 4);
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    })
    .join(" ");
  return (
    <div className="curve-cell">
      <svg className="curve-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <polyline points={pts} fill="none" stroke="#19e682" strokeWidth="0.6" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="curve-axis">
        <span>wei ?</span>
        <span>mp {marginal}</span>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// BUCKET ROW — threshold pill + curve + price + buy form
// ----------------------------------------------------------------------------
function BucketRow({
  bucket,
  account,
  marketTradeable,
  onBuy,
  busy,
  portfolioPositionId,
  bucketSettled,
}: {
  bucket: BookBucket;
  account?: Hex;
  marketTradeable: boolean;
  onBuy: (bucketId: number, weiAmount: bigint) => void;
  busy: boolean;
  portfolioPositionId?: number;
  bucketSettled: boolean;
}) {
  const [samples, setSamples] = useState<CurveSample[]>([]);
  const [genIn, setGenIn] = useState("0.001");
  const [quote, setQuote] = useState<svc.QuoteResult | null>(null);

  useEffect(() => {
    let alive = true;
    svc
      .getAmmCurveQuote(bucket.bucketId, 12)
      .then((s) => alive && setSamples(s))
      .catch(() => alive && setSamples([]));
    return () => {
      alive = false;
    };
  }, [bucket.bucketId, bucket.totalSharesOutstanding]);

  useEffect(() => {
    let alive = true;
    const wei = genToWei(genIn);
    if (wei <= 0n) {
      setQuote(null);
      return;
    }
    const t = setTimeout(() => {
      svc
        .quoteBuy(bucket.bucketId, wei)
        .then((q) => alive && setQuote(q))
        .catch(() => alive && setQuote(null));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [genIn, bucket.bucketId, bucket.ammXWei]);

  return (
    <div className="bucket-row">
      <div className="threshold-pill">
        ={bucket.thresholdN} / {bucket.windowEpochs}ep
        <span className="tag">{bucket.labelTag}</span>
        {bucketSettled && (
          <span
            className={`pill ${bucket.won ? "pill-won" : "pill-lost"}`}
            style={{ marginTop: 4, display: "inline-block" }}
          >
            {bucket.won ? "WON" : "LOST"}
          </span>
        )}
      </div>

      <MiniCurve samples={samples} marginal={bucket.marginalPriceWeiPerShare} />

      <div className="price-cell">
        <div className="price-big">{Number(bucket.marginalPriceWeiPerShare).toLocaleString()}</div>
        <div className="price-sub">wei/share · {bpsToPct(bucket.impliedYesProbBps)}% yes</div>
        <div className="prob-bar">
          <span style={{ width: `${Math.min(100, bucket.impliedYesProbBps / 100)}%` }} />
        </div>
        <div className="price-sub" style={{ marginTop: 3 }}>
          stake {weiToGen(bucket.totalWeiIn)} · {bucket.buyerCount} hldrs · {bucketLabel(bucket.status)}
        </div>
      </div>

      <div>
        {marketTradeable ? (
          <div className="buy-form">
            <div className="row">
              <input value={genIn} onChange={(e) => setGenIn(e.target.value)} placeholder="GEN in" inputMode="decimal" />
              <button
                className="btn sm"
                disabled={!account || busy || !quote || quote.sharesQuoted <= 0}
                onClick={() => onBuy(bucket.bucketId, genToWei(genIn))}
              >
                BUY • {genIn} GEN
              </button>
            </div>
            <div className="buy-quote">
              {quote ? (
                <>
                  ? <b>{quote.sharesQuoted.toLocaleString()}</b> shares · fee {weiToGen(quote.feeWei)} GEN · mp{" "}
                  {Number(quote.marginalPriceWeiPerShare).toLocaleString()}
                </>
              ) : (
                <span className="dim">enter amount for quote…</span>
              )}
            </div>
          </div>
        ) : bucketSettled && bucket.won ? (
          <div className="buy-quote">
            pool {weiToGen(bucket.payoutPoolWei)} GEN ·{" "}
            {portfolioPositionId !== undefined ? "claim in portfolio ?" : "winning bucket"}
          </div>
        ) : (
          <div className="buy-quote dim">trading closed</div>
        )}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// WHAT-IF SIMULATOR
// ----------------------------------------------------------------------------
function WhatIfSimulator({ marketId, maxThreshold }: { marketId: number; maxThreshold: number }) {
  const [commits, setCommits] = useState(20);
  const [sim, setSim] = useState<SettleSimulation | null>(null);
  const cap = Math.max(100, maxThreshold * 2);

  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      svc
        .predictSettleOutcome(marketId, commits)
        .then((s) => alive && setSim(s))
        .catch(() => alive && setSim(null));
    }, 120);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [marketId, commits]);

  return (
    <div className="panel">
      <div className="panel-head">
        WHAT-IF SIMULATOR <span className="count">predict_settle_outcome</span>
      </div>
      <div className="panel-body">
        <label className="fld">
          hypothetical active_commits_90d = <b className="up">{commits}</b>
        </label>
        <input type="range" min={0} max={cap} value={commits} onChange={(e) => setCommits(Number(e.target.value))} />
        {sim && (
          <>
            <div className="sim-verdict">
              verdict ? <span className="up">{sim.predictedVerdict}</span>
            </div>
            <div className="sim-readout">
              <div className="sim-col win">
                <h4>
                  WIN ({sim.winningBuckets.length}) · {weiToGen(sim.winnersWeiTotal)}
                </h4>
                {sim.winningBuckets.map((b) => (
                  <div className="sim-bucket" key={b.bucketId}>
                    <span>={b.thresholdN}</span>
                    <span className="up">{weiToGen(b.totalWeiIn)}</span>
                  </div>
                ))}
                {sim.winningBuckets.length === 0 && <div className="tiny dim">none</div>}
              </div>
              <div className="sim-col lose">
                <h4>
                  LOSE ({sim.losingBuckets.length}) · {weiToGen(sim.losersWeiTotal)}
                </h4>
                {sim.losingBuckets.map((b) => (
                  <div className="sim-bucket" key={b.bucketId}>
                    <span>={b.thresholdN}</span>
                    <span className="down">{weiToGen(b.totalWeiIn)}</span>
                  </div>
                ))}
                {sim.losingBuckets.length === 0 && <div className="tiny dim">none</div>}
              </div>
            </div>
            <div className="kv" style={{ marginTop: 8 }}>
              <span className="k">? winners pool</span>
              <span className="v up">{weiToGen(sim.toWinnersWei)} GEN</span>
            </div>
            <div className="kv">
              <span className="k">? bounty pool</span>
              <span className="v amber">{weiToGen(sim.toBountyWei)} GEN</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// LIFECYCLE ACTIONS for the selected market
// ----------------------------------------------------------------------------
function LifecycleActions({
  market,
  timing,
  account,
  busy,
  onLock,
  onResolve,
  onSettle,
  onDispute,
  onResolveDispute,
  onWithdrawBond,
  activeDispute,
}: {
  market: MarketView;
  timing?: MarketTiming;
  account?: Hex;
  busy: boolean;
  onLock: () => void;
  onResolve: () => void;
  onSettle: () => void;
  onDispute: (rationale: string) => void;
  onResolveDispute: (disputeId: number) => void;
  onWithdrawBond: () => void;
  activeDispute: DisputeView | null;
}) {
  const [rationale, setRationale] = useState("");
  const isOracle = !!account && market.oracle.toLowerCase() === account.toLowerCase();
  const proportionalBond = (BigInt(market.totalStakeWei || "0") * 1500n) / 10000n;
  const disputeBondWei =
    proportionalBond > svc.DISPUTE_BOND_MIN_WEI ? proportionalBond : svc.DISPUTE_BOND_MIN_WEI;
  const disputeBond = weiToGen(disputeBondWei.toString());

  return (
    <div className="panel">
      <div className="panel-head">
        MARKET LIFECYCLE <span className="count">{statusLabel(market.status)}</span>
      </div>
      <div className="panel-body">
        {timing && (
          <div className="trade-meta" style={{ marginBottom: 8 }}>
            <span>
              lock in <b>{timing.epochsToLock}</b> ep
            </span>
            <span>
              resolve in <b>{timing.epochsToResolve}</b> ep
            </span>
          </div>
        )}

        <div className="row-actions">
          <button className="btn sm" disabled={busy || !account || market.status !== 0} onClick={onLock}>
            <Lock size={11} weight="bold" /> LOCK MARKET
          </button>
          <button
            className="btn sm"
            disabled={busy || !account || market.status !== 2 || market.disputeOpen}
            onClick={onSettle}
          >
            <Scales size={11} weight="bold" /> SETTLE
          </button>
          {isOracle && market.status === 4 && (
            <button className="btn sm" disabled={busy} onClick={onWithdrawBond}>
              WITHDRAW BOND
            </button>
          )}
        </div>

        {market.status === 1 && (
          <>
            <label className="fld">
              resolve_market — validators fetch GitHub commits for {market.windowStartIso} ? {market.windowEndIso}
            </label>
            <button
              className="btn block"
              style={{ marginTop: 6 }}
              disabled={busy || !account}
              onClick={onResolve}
            >
              <Gavel size={11} weight="bold" /> RESOLVE • 0.005 GEN BOND
            </button>
          </>
        )}

        {market.status === 2 && !market.disputeOpen && (
          <>
            <label className="fld">dispute_resolution — rationale + 15% bond ({disputeBond} GEN)</label>
            <textarea
              value={rationale}
              onChange={(e) => setRationale(e.target.value)}
              placeholder="why is the oracle verdict wrong?"
            />
            <button
              className="btn block amber"
              style={{ marginTop: 6 }}
              disabled={busy || !account || rationale.trim().length < 4}
              onClick={() => onDispute(rationale)}
            >
              <ShieldWarning size={11} weight="bold" /> OPEN DISPUTE
            </button>
          </>
        )}

        {market.disputeOpen && activeDispute && !activeDispute.resolved && (
          <>
            <label className="fld">
              resolve_dispute #{activeDispute.disputeId} — validators re-fetch the same canonical window
            </label>
            <button
              className="btn block amber"
              style={{ marginTop: 6 }}
              disabled={busy || !account}
              onClick={() => onResolveDispute(activeDispute.disputeId)}
            >
              RE-RUN ORACLE
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// SUBMIT DRAWER
// ----------------------------------------------------------------------------
function SubmitDrawer({
  onClose,
  onSubmit,
  busy,
}: {
  onClose: () => void;
  onSubmit: (f: {
    repoUrl: string;
    locksInEpochs: number;
    resolvesInEpochs: number;
    windowStartIso: string;
    windowEndIso: string;
  }) => void;
  busy: boolean;
}) {
  const [repoUrl, setRepoUrl] = useState("https://github.com/");
  const [locks, setLocks] = useState(3);
  const [resolves, setResolves] = useState(6);
  const [windowStartIso, setWindowStartIso] = useState("2026-01-01T00:00:00Z");
  const [windowEndIso, setWindowEndIso] = useState("2026-03-31T23:59:59Z");

  return (
    <div className="drawer-scrim" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h3>SUBMIT REPO</h3>
          <button className="x-close" onClick={onClose}>
            ?
          </button>
        </div>
        <div className="drawer-body">
          <div className="drawer-section">
            <h4>NEW PREDICTION MARKET</h4>
            <label className="fld">repo_url (must reference github.com)</label>
            <input value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} />
            <label className="fld">locks_in_epochs (=2)</label>
            <input type="number" min={2} value={locks} onChange={(e) => setLocks(Number(e.target.value))} />
            <label className="fld">resolves_in_epochs (&gt; locks)</label>
            <input type="number" min={3} value={resolves} onChange={(e) => setResolves(Number(e.target.value))} />
            <label className="fld">GitHub evidence window start (UTC)</label>
            <input value={windowStartIso} onChange={(e) => setWindowStartIso(e.target.value)} />
            <label className="fld">GitHub evidence window end (UTC)</label>
            <input value={windowEndIso} onChange={(e) => setWindowEndIso(e.target.value)} />
            <button
              className="btn block"
              style={{ marginTop: 12 }}
              disabled={
                busy || !repoUrl.includes("github.com") || resolves <= locks || locks < 2
                || windowEndIso <= windowStartIso
              }
              onClick={() =>
                onSubmit({
                  repoUrl,
                  locksInEpochs: locks,
                  resolvesInEpochs: resolves,
                  windowStartIso,
                  windowEndIso,
                })
              }
            >
              <Plus size={11} weight="bold" /> OPEN MARKET (5 BUCKETS)
            </button>
            <div className="tiny" style={{ marginTop: 8 }}>
              Opens thresholds =3, =10, =20, =40, and =80 over the same immutable UTC window.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// ADMIN DRAWER
// ----------------------------------------------------------------------------
function AdminDrawer({
  onClose,
  busy,
  stats,
  markets,
  onAdvance,
  onSetAdmin,
  onWithdrawFees,
  onGrantBounty,
}: {
  onClose: () => void;
  busy: boolean;
  stats: GlobalStats | null;
  markets: MarketView[];
  onAdvance: () => void;
  onSetAdmin: (a: string) => void;
  onWithdrawFees: (gen: string) => void;
  onGrantBounty: (f: { marketId: number; recipientHex: string; amountGen: string; proof: string }) => void;
}) {
  const settled = markets.filter((m) => m.status === 4);
  const [newAdmin, setNewAdmin] = useState("");
  const [feeGen, setFeeGen] = useState("0");
  const [bMarket, setBMarket] = useState<number>(settled[0]?.marketId ?? markets[0]?.marketId ?? 0);
  const [bRecipient, setBRecipient] = useState("");
  const [bAmount, setBAmount] = useState("0");
  const [bProof, setBProof] = useState("");

  return (
    <div className="drawer-scrim" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h3>ADMIN CONSOLE</h3>
          <button className="x-close" onClick={onClose}>
            ?
          </button>
        </div>
        <div className="drawer-body">
          <div className="drawer-section">
            <h4>EPOCH KEEPER</h4>
            <div className="kv">
              <span className="k">current_epoch</span>
              <span className="v amber">{stats?.currentEpoch ?? "—"}</span>
            </div>
            <button className="btn block amber" style={{ marginTop: 8 }} disabled={busy} onClick={onAdvance}>
              <ArrowsClockwise size={11} weight="bold" /> ADVANCE EPOCH
            </button>
          </div>

          <div className="drawer-section">
            <h4>PROTOCOL FEES</h4>
            <div className="kv">
              <span className="k">accrued</span>
              <span className="v green">{stats ? weiToGen(stats.totalProtocolFeesWei) : "—"} GEN</span>
            </div>
            <label className="fld">amount to sweep (GEN)</label>
            <input value={feeGen} onChange={(e) => setFeeGen(e.target.value)} inputMode="decimal" />
            <button className="btn block" style={{ marginTop: 8 }} disabled={busy} onClick={() => onWithdrawFees(feeGen)}>
              <CurrencyCircleDollar size={11} weight="bold" /> SWEEP FEES
            </button>
          </div>

          <div className="drawer-section">
            <h4>GRANT REVIVAL BOUNTY</h4>
            <label className="fld">market (settled only)</label>
            <select value={bMarket} onChange={(e) => setBMarket(Number(e.target.value))}>
              {settled.length === 0 && <option value={0}>no settled markets</option>}
              {settled.map((m) => (
                <option key={m.marketId} value={m.marketId}>
                  #{m.marketId} · {weiToGen(m.bountyPoolRemainingWei)} GEN left
                </option>
              ))}
            </select>
            <label className="fld">recipient_hex</label>
            <input value={bRecipient} onChange={(e) => setBRecipient(e.target.value)} placeholder="0x…" />
            <label className="fld">amount (GEN)</label>
            <input value={bAmount} onChange={(e) => setBAmount(e.target.value)} inputMode="decimal" />
            <label className="fld">proof (=30 chars)</label>
            <textarea value={bProof} onChange={(e) => setBProof(e.target.value)} placeholder="proof of landed commits…" />
            <button
              className="btn block"
              style={{ marginTop: 8 }}
              disabled={busy || !bRecipient || bProof.trim().length < 30}
              onClick={() => onGrantBounty({ marketId: bMarket, recipientHex: bRecipient, amountGen: bAmount, proof: bProof })}
            >
              GRANT BOUNTY
            </button>
          </div>

          <div className="drawer-section">
            <h4>ROTATE ADMIN</h4>
            <label className="fld">new_admin</label>
            <input value={newAdmin} onChange={(e) => setNewAdmin(e.target.value)} placeholder="0x…" />
            <button
              className="btn block red"
              style={{ marginTop: 8 }}
              disabled={busy || !newAdmin}
              onClick={() => onSetAdmin(newAdmin)}
            >
              SET ADMIN
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// LANDING — terminal boot cover. Explains the mechanic, then drops you onto
// the floor. Same phosphor-green-on-black identity as the dashboard.
// ----------------------------------------------------------------------------
type TickerItem = { id: number; prob: number; cls: string; status: string };

const HOW_STEPS: { n: string; title: string; body: string }[] = [
  {
    n: "01",
    title: "OPEN A MARKET",
    body:
      "Submit a GitHub repo and post an oracle bond (= 0.005 GEN). Pulsecheck opens 5 threshold buckets at once — \u201c=3 commits in 3 epochs\u201d, \u201c=10 in 3\u201d, \u201c=20 in 6\u201d, \u201c=40 in 6\u201d, \u201c=80 in 12\u201d. You also set when trading locks and when the oracle may resolve.",
  },
  {
    n: "02",
    title: "BUY THE BUCKETS",
    body:
      "Each bucket runs its own constant-product AMM (k = x\u00b7y). Buying shares with GEN moves the curve, so the more capital flows into a bucket the pricier its shares get. A 2% protocol fee is taken off the top; quote_buy previews shares and price impact before you commit.",
  },
  {
    n: "03",
    title: "ORACLE READS THE COMMITS",
    body:
      "At lock the trading stops; at resolve, validators fetch commit SHAs from GitHub's canonical API for the market's immutable UTC window. The exact SHA set is hashed on-chain and every bucket whose threshold = that count wins. The first resolver becomes the oracle of record and stakes the bond.",
  },
  {
    n: "04",
    title: "CLAIM, DISPUTE, REVIVE",
    body:
      "Losing buckets are split 70% pro-rata to winners\u2019 payout pools and 30% to a revival bounty pool. Winners claim shares / total_shares \u00d7 pool. A whistleblower can dispute with a 15% bond; the re-oracle can OVERTURN the verdict, slash the oracle bond, and pay 40% to the challenger. Admins grant bounties to contributors who landed real commits.",
  },
];

const FAQ_ITEMS: { q: string; a: string }[] = [
  {
    q: "Is this real money? What do I stake?",
    a: "Pulsecheck runs on GenLayer studionet — a testnet. You stake testnet GEN, not real funds. A minimum buy is 0.00001 GEN per purchase and the oracle bond is 0.005 GEN. Nothing here has mainnet value; it is a demonstration of the mechanic.",
  },
  {
    q: "How does the AMM price bucket shares?",
    a: "Every bucket holds virtual reserves (amm_x_wei on the quote side, amm_y_shares on the share side) with the invariant k = x\u00b7y. When you send dx wei (net of the 2% fee), the curve delivers dy = y \u2212 k/(x+dx) shares, then the reserves update. As a bucket fills, shares get more expensive — the marginal price and implied \u201cyes\u201d probability rise. Use the per-bucket curve preview to see price impact before buying.",
  },
  {
    q: "What exactly does the GitHub evidence resolver verify?",
    a: "After the resolve epoch, GenLayer validators independently fetch GitHub's commits API for the market's immutable UTC start/end window. They must agree exactly on the canonical SHA set and its digest. Every bucket with threshold_N = that objective commit count is marked WON; the market verdict is MAINTAINED (=20), STALE (=3), or ABANDONED.",
  },
  {
    q: "How do disputes and overturns work?",
    a: "During the fixed challenge period, anyone can call dispute_resolution with a rationale and a bond worth the greater of 15% of market stake or 0.001 GEN. resolve_dispute re-fetches the same canonical GitHub window. If a changed SHA set flips the verdict or any bucket, 40% of the oracle bond rewards the challenger and settlement remains available through the normal payout path. If it fails, the challenger bond becomes part of the conserved bounty pool.",
  },
  {
    q: "How do bounties pay out?",
    a: "Settlement routes 30% of every losing bucket into the market\u2019s revival bounty pool (and failed-dispute bonds top it up too). The admin curator then calls grant_revival_bounty to award slices of that pool to contributors who can prove — via an on-chain proof string — that they landed real commits during the window. Successful disputes additionally pay the challenger 40% of the slashed oracle bond.",
  },
  {
    q: "Who advances the epoch and runs the lifecycle?",
    a: "Epochs are the contract\u2019s clock. Only the admin can call advance_epoch. Other lifecycle steps are permissionless: anyone may lock_market once locks_at_epoch is reached, anyone may resolve_market (becoming the bonded oracle of record) after resolves_at_epoch, and anyone may settle_market once it is RESOLVED with no open dispute. Winners then claim their own payouts.",
  },
];

function FaqAccordion() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <div className="lp-faq">
      {FAQ_ITEMS.map((item, i) => {
        const isOpen = open === i;
        return (
          <div className={`lp-faq-item ${isOpen ? "open" : ""}`} key={i}>
            <button
              className="lp-faq-q"
              aria-expanded={isOpen}
              onClick={() => setOpen(isOpen ? null : i)}
            >
              <span className="lp-faq-marker">{isOpen ? "[\u2212]" : "[+]"}</span>
              <span className="lp-faq-text">{item.q}</span>
              <span className="lp-faq-idx">Q{String(i + 1).padStart(2, "0")}</span>
            </button>
            {isOpen && <div className="lp-faq-a">{item.a}</div>}
          </div>
        );
      })}
    </div>
  );
}

function Landing({
  onEnter,
  tickerItems,
  stats,
  marketCount,
  disputesLive,
}: {
  onEnter: () => void;
  tickerItems: TickerItem[];
  stats: GlobalStats | null;
  marketCount: number;
  disputesLive: number;
}) {
  return (
    <div className="lp">
      {/* TICKER — same marquee strip as the floor */}
      <div className="ticker">
        <div className="ticker-track">
          {[...tickerItems, ...tickerItems].map((t, i) => (
            <span className="ticker-item" key={i}>
              <b>MKT/{t.id}</b> <span className={t.cls}>{bpsToPct(t.prob)}% YES</span> · {t.status}
            </span>
          ))}
          {tickerItems.length === 0 && (
            <span className="ticker-item dim">
              PULSECHECK // repo-activity prediction terminal // genlayer studionet // boot sequence ready
            </span>
          )}
        </div>
      </div>

      {/* TOPBAR — brand + reachable ConnectButton */}
      <div className="topbar">
        <div className="brand">
          <span className="brand-mark">PULSECHECK</span>
          <span className="brand-sub">repo-activity prediction terminal · genlayer studionet</span>
        </div>
        <div className="topbar-right">
          <span className="epoch-chip">
            EPOCH <b>{stats?.currentEpoch ?? "—"}</b>
          </span>
          <ConnectButton showBalance={false} chainStatus="icon" accountStatus="address" />
        </div>
      </div>

      <div className="lp-scroll">
        {/* HERO */}
        <section className="lp-hero">
          <div className="lp-boot">
            <span className="lp-prompt">user@pulsecheck</span>:<span className="lp-path">~/floor</span>${" "}
            <span className="lp-cmd">./pulsecheck --open-market</span>
            <span className="lp-caret">¦</span>
          </div>
          <h1 className="lp-title">
            BET ON WHETHER<br />A REPO STAYS ALIVE.
          </h1>
          <p className="lp-lede">
            Pulsecheck is a stake-weighted prediction market on open-source repo health. Submit a GitHub
            project, trade shares across commit-threshold buckets on a per-bucket AMM, and let GenLayer validators
            read the commit log and settle the verdict. Winners split the losers&rsquo; stake; a dispute layer can
            overturn a bad oracle and a bounty pool pays the people who actually revive the code.
          </p>
          <div className="lp-cta-row">
            <button className="btn lp-cta" onClick={onEnter}>
              ENTER THE FLOOR ?
            </button>
            <button className="btn ghost lp-cta-2" onClick={onEnter}>
              OPEN A MARKET
            </button>
          </div>
          <div className="lp-statline">
            <span>
              <b>{stats?.nextMarketId ?? marketCount}</b> MARKETS
            </span>
            <span className="lp-dot">·</span>
            <span>
              <b className="green">{stats?.settledCount ?? 0}</b> SETTLED
            </span>
            <span className="lp-dot">·</span>
            <span>
              <b className="red">{stats?.overturnedCount ?? 0}</b> OVERTURNED
            </span>
            <span className="lp-dot">·</span>
            <span>
              <b className="amber">{disputesLive}</b> DISPUTES LIVE
            </span>
            <span className="lp-dot">·</span>
            <span>
              STAKE IN MOTION <b>{stats ? weiToGen(stats.totalStakeInMotionWei) : "0"}</b> GEN
            </span>
          </div>
        </section>

        {/* HOW IT WORKS */}
        <section className="lp-section">
          <div className="ascii-divider lp-divider">+---- HOW THE FLOOR WORKS ----+</div>
          <div className="lp-steps">
            {HOW_STEPS.map((s) => (
              <div className="lp-step" key={s.n}>
                <div className="lp-step-n">{s.n}</div>
                <div className="lp-step-title">{s.title}</div>
                <div className="lp-step-body">{s.body}</div>
              </div>
            ))}
          </div>
        </section>

        {/* FAQ */}
        <section className="lp-section">
          <div className="ascii-divider lp-divider">+---- FAQ // READ BEFORE YOU STAKE ----+</div>
          <FaqAccordion />
        </section>

        {/* FOOTER CTA */}
        <section className="lp-footer">
          <div className="lp-footer-line">
            Phosphor terminal · constant-product AMM · canonical GitHub evidence · dispute &amp; bounty layer
          </div>
          <button className="btn lp-cta" onClick={onEnter}>
            ENTER THE FLOOR ?
          </button>
        </section>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------------------
// MAIN APP
// ----------------------------------------------------------------------------
export function App() {
  const { address } = useAccount();
  const account = address as Hex | undefined;

  const [markets, setMarkets] = useState<MarketView[]>([]);
  const [stats, setStats] = useState<GlobalStats | null>(null);
  const [bountyStats, setBountyStats] = useState<BountyStats | null>(null);
  const [holdersOverview, setHoldersOverview] = useState<HoldersOverview | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [books, setBooks] = useState<Record<number, MarketBook>>({});
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedBook, setSelectedBook] = useState<MarketBook | null>(null);
  const [selectedTiming, setSelectedTiming] = useState<MarketTiming | undefined>();
  const [selectedAmmState, setSelectedAmmState] = useState<MarketAmmState | null>(null);
  const [selectedPayouts, setSelectedPayouts] = useState<PayoutBucket[]>([]);
  const [selectedRepoHistory, setSelectedRepoHistory] = useState<RepoMarketHistory | null>(null);
  const [bucketHolders, setBucketHolders] = useState<
    { bucketId: number; labelTag: string; holders: BucketHolder[]; posIds: number[] }[]
  >([]);
  const [activeDispute, setActiveDispute] = useState<DisputeView | null>(null);
  const [marketBounties, setMarketBounties] = useState<BountyView[]>([]);
  const [disputeBoard, setDisputeBoard] = useState<DisputeView[]>([]);
  const [oracleHistory, setOracleHistory] = useState<OracleHistory | null>(null);
  const [portfolio, setPortfolio] = useState<HolderPortfolio | null>(null);
  const [holderMarketPos, setHolderMarketPos] = useState<HolderMarketPosition | null>(null);
  const [holderBountyIds, setHolderBountyIds] = useState<number[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [registered, setRegistered] = useState(false);

  // Landing gate — the terminal boot cover shown before entering the floor.
  const [entered, setEntered] = useState(false);

  const [leftTab, setLeftTab] = useState<"index" | "disputes" | "bounty">("index");
  const [rightTab, setRightTab] = useState<"portfolio" | "oracle" | "board">("portfolio");
  const [showSubmit, setShowSubmit] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);

  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ msg: string; kind: "ok" | "err" | "busy" } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>();

  const isAdmin = !!account && !!stats && stats.admin.toLowerCase() === account.toLowerCase();

  const flash = useCallback((msg: string, kind: "ok" | "err" | "busy" = "ok") => {
    setToast({ msg, kind });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    if (kind !== "busy") toastTimer.current = setTimeout(() => setToast(null), 4500);
  }, []);

  // -- global refresh ------------------------------------------------------
  const refreshGlobal = useCallback(async () => {
    try {
      const [ms, gs, bs, board, lb, ho, ct] = await Promise.all([
        svc.loadAllMarkets(),
        svc.getGlobalStats(),
        svc.getBountyStats(),
        svc.loadDisputeBoard(),
        svc.getLeaderboard(10),
        svc.getHoldersOverview().catch(() => null),
        svc.getCounts().catch(() => null),
      ]);
      setMarkets(ms);
      setStats(gs);
      setBountyStats(bs);
      setDisputeBoard(board);
      setLeaderboard(lb);
      setHoldersOverview(ho);
      setCounts(ct);
      const bookEntries = await Promise.all(
        ms.map(async (m) => {
          try {
            return [m.marketId, await svc.getMarketBook(m.marketId)] as const;
          } catch {
            return null;
          }
        })
      );
      const bk: Record<number, MarketBook> = {};
      bookEntries.forEach((e) => {
        if (e) bk[e[0]] = e[1];
      });
      setBooks(bk);
      setSelectedId((cur) => (cur === null && ms.length > 0 ? ms[0].marketId : cur));
    } catch (e: any) {
      flash(`load failed: ${e?.message ?? e}`, "err");
    }
  }, [flash]);

  // -- selected-market refresh -----------------------------------------------
  const refreshSelected = useCallback(async () => {
    if (selectedId === null) return;
    try {
      const [book, timing] = await Promise.all([svc.getMarketBook(selectedId), svc.getMarketTiming(selectedId)]);
      setSelectedBook(book);
      setSelectedTiming(timing);
      const [disp, bounties, ammState, payouts, repoHist] = await Promise.all([
        svc.getDisputeForMarket(selectedId).catch(() => null),
        svc.loadMarketBounties(selectedId).catch(() => [] as BountyView[]),
        svc.getMarketAmmState(selectedId).catch(() => null),
        svc.getMarketPayoutsTable(selectedId).catch(() => [] as PayoutBucket[]),
        svc.getRepoMarketHistory(book.repoUrl).catch(() => null),
      ]);
      setActiveDispute(disp);
      setMarketBounties(bounties);
      setSelectedAmmState(ammState);
      setSelectedPayouts(payouts);
      setSelectedRepoHistory(repoHist);
      // Per-bucket holder rosters (get_bucket_holders + list_positions_for_bucket).
      const holderRows = await Promise.all(
        book.buckets.map(async (b) => {
          const [holders, posIds] = await Promise.all([
            svc.getBucketHolders(b.bucketId).catch(() => [] as BucketHolder[]),
            svc.listPositionsForBucket(b.bucketId).catch(() => [] as number[]),
          ]);
          return { bucketId: b.bucketId, labelTag: b.labelTag, holders, posIds };
        })
      );
      setBucketHolders(holderRows);
    } catch (e: any) {
      flash(`market load failed: ${e?.message ?? e}`, "err");
    }
  }, [selectedId, flash]);

  // -- wallet-scoped refresh -------------------------------------------------
  const refreshWallet = useCallback(async () => {
    if (!account) {
      setPortfolio(null);
      setOracleHistory(null);
      setRegistered(false);
      setHolderBountyIds([]);
      setHolderMarketPos(null);
      return;
    }
    try {
      const [pf, oh, prof, bounties, hmp] = await Promise.all([
        svc.getHolderPortfolio(account).catch(() => null),
        svc.getOracleHistory(account).catch(() => null),
        svc.getPredictorProfile(account).catch(() => null),
        svc.listBountiesOf(account).catch(() => [] as number[]),
        selectedId !== null ? svc.getHolderMarketPosition(selectedId, account).catch(() => null) : Promise.resolve(null),
      ]);
      setPortfolio(pf);
      setOracleHistory(oh);
      setRegistered(!!prof);
      setHolderBountyIds(bounties);
      setHolderMarketPos(hmp);
    } catch {
      /* ignore */
    }
  }, [account, selectedId]);

  useEffect(() => {
    void refreshGlobal();
  }, [refreshGlobal]);
  useEffect(() => {
    void refreshSelected();
  }, [refreshSelected]);
  useEffect(() => {
    void refreshWallet();
  }, [refreshWallet]);

  // -- tx wrapper ------------------------------------------------------------
  const run = useCallback(
    async (label: string, fn: () => Promise<unknown>) => {
      if (!account) {
        flash("connect a wallet first", "err");
        return;
      }
      setBusy(true);
      flash(`${label}…`, "busy");
      try {
        await fn();
        flash(`${label} ?`, "ok");
        await Promise.all([refreshGlobal(), refreshSelected(), refreshWallet()]);
      } catch (e: any) {
        flash(`${label} failed: ${e?.shortMessage ?? e?.message ?? e}`, "err");
      } finally {
        setBusy(false);
      }
    },
    [account, flash, refreshGlobal, refreshSelected, refreshWallet]
  );

  // -- action handlers -------------------------------------------------------
  const doRegister = () => run("register predictor", () => svc.registerPredictor(account!));
  const doBuy = (bucketId: number, weiAmount: bigint) =>
    run(`buy bucket #${bucketId}`, () => svc.buyShares(account!, bucketId, weiAmount));
  const doClaim = (positionId: number) => run(`claim position #${positionId}`, () => svc.claimPayout(account!, positionId));
  const doLock = () => selectedId !== null && run("lock market", () => svc.lockMarket(account!, selectedId));
  const doSettle = () => selectedId !== null && run("settle market", () => svc.settleMarket(account!, selectedId));
  const doWithdrawBond = () =>
    selectedId !== null && run("withdraw oracle bond", () => svc.withdrawOracleBond(account!, selectedId));
  const doResolve = () =>
    selectedId !== null &&
    run("resolve market", () => svc.resolveMarket(account!, selectedId, svc.ORACLE_BOND_REQUIRED_WEI));
  const doDispute = (rationale: string) => {
    if (selectedId === null) return;
    const market = markets.find((m) => m.marketId === selectedId);
    if (!market) return;
    const proportionalBond = (BigInt(market.totalStakeWei || "0") * 1500n) / 10000n;
    const bond =
      proportionalBond > svc.DISPUTE_BOND_MIN_WEI ? proportionalBond : svc.DISPUTE_BOND_MIN_WEI;
    void run("open dispute", () => svc.disputeResolution(account!, selectedId, rationale, bond));
  };
  const doResolveDispute = (disputeId: number) =>
    run("resolve dispute", () => svc.resolveDispute(account!, disputeId));
  const doSubmit = (f: {
    repoUrl: string;
    locksInEpochs: number;
    resolvesInEpochs: number;
    windowStartIso: string;
    windowEndIso: string;
  }) => {
    void run("submit repo", () =>
      svc.submitRepo(account!, {
        repoUrl: f.repoUrl,
        locksInEpochs: f.locksInEpochs,
        resolvesInEpochs: f.resolvesInEpochs,
        windowStartIso: f.windowStartIso,
        windowEndIso: f.windowEndIso,
      })
    ).then(() => setShowSubmit(false));
  };
  const doAdvance = () => run("advance epoch", () => svc.advanceEpoch(account!));
  const doSetAdmin = (a: string) => run("set admin", () => svc.setAdmin(account!, a));
  const doWithdrawFees = (gen: string) => run("sweep fees", () => svc.adminWithdrawProtocolFees(account!, genToWei(gen)));
  const doGrantBounty = (f: { marketId: number; recipientHex: string; amountGen: string; proof: string }) =>
    run("grant bounty", () =>
      svc.grantRevivalBounty(account!, {
        marketId: f.marketId,
        recipientHex: f.recipientHex,
        amountWei: genToWei(f.amountGen),
        proof: f.proof,
      })
    );

  // -- derived ---------------------------------------------------------------
  const selectedMarket = useMemo(() => markets.find((m) => m.marketId === selectedId) ?? null, [markets, selectedId]);
  const tradeable = !!selectedMarket && selectedMarket.status === 0 && (selectedTiming?.epochsToLock ?? 1) > 0;
  const settled = !!selectedMarket && (selectedMarket.status === 4 || selectedMarket.status === 5);
  const maxThreshold = useMemo(
    () => (selectedBook ? Math.max(...selectedBook.buckets.map((b) => b.thresholdN), 80) : 80),
    [selectedBook]
  );

  const posByBucket = useMemo(() => {
    const m: Record<number, number> = {};
    portfolio?.positions.forEach((p) => {
      m[p.bucketId] = p.positionId;
    });
    return m;
  }, [portfolio]);

  const tickerItems = useMemo(() => {
    return markets.map((m) => {
      const book = books[m.marketId];
      const prob = book?.buckets?.[0]?.impliedYesProbBps ?? 0;
      const up = prob >= 5000;
      const cls = m.disputeOpen ? "ticker-disputed" : up ? "ticker-up" : "ticker-down";
      return { id: m.marketId, prob, cls, status: statusLabel(m.status) };
    });
  }, [markets, books]);

  // -- LANDING GATE ----------------------------------------------------------
  // Before entering the floor we show a terminal boot/ticker cover that
  // explains the mechanic. The existing dashboard below is untouched.
  if (!entered) {
    return (
      <Landing
        onEnter={() => setEntered(true)}
        tickerItems={tickerItems}
        stats={stats}
        marketCount={markets.length}
        disputesLive={disputeBoard.filter((d) => !d.resolved).length}
      />
    );
  }

  return (
    <>
      {/* TICKER */}
      <div className="ticker">
        <div className="ticker-track">
          {[...tickerItems, ...tickerItems].map((t, i) => (
            <span className="ticker-item" key={i}>
              <b>MKT/{t.id}</b> <span className={t.cls}>{bpsToPct(t.prob)}% YES</span> · {t.status}
            </span>
          ))}
          {tickerItems.length === 0 && <span className="ticker-item dim">no markets — submit a repo to open one</span>}
        </div>
      </div>

      {/* TOPBAR */}
      <div className="topbar">
        <div className="brand">
          <span className="brand-mark">PULSECHECK</span>
          <span className="brand-sub">repo-activity prediction terminal · genlayer studionet</span>
        </div>
        <div className="topbar-right">
          <button
            className="back-btn"
            type="button"
            onClick={() => setEntered(false)}
            title="Return to overview"
            aria-label="Return to overview"
          >
            ? OVERVIEW
          </button>
          <span className="epoch-chip">
            EPOCH <b>{stats?.currentEpoch ?? "—"}</b>
          </span>
          {account && !registered && (
            <button className="btn sm" disabled={busy} onClick={doRegister}>
              REGISTER PREDICTOR
            </button>
          )}
          <button className="btn sm" onClick={() => setShowSubmit(true)}>
            <Plus size={11} weight="bold" /> SUBMIT REPO
          </button>
          {isAdmin && (
            <button className="btn sm amber" onClick={() => setShowAdmin(true)}>
              <GearSix size={11} weight="bold" /> ADMIN
            </button>
          )}
          <ConnectButton showBalance={false} chainStatus="icon" accountStatus="address" />
        </div>
      </div>

      {/* STAT STRIP */}
      <div className="statstrip">
        <div className="stat">
          <div className="stat-label">markets</div>
          <div className="stat-value">{stats?.nextMarketId ?? markets.length}</div>
        </div>
        <div className="stat">
          <div className="stat-label">settled</div>
          <div className="stat-value green">{stats?.settledCount ?? 0}</div>
        </div>
        <div className="stat">
          <div className="stat-label">overturned</div>
          <div className="stat-value red">{stats?.overturnedCount ?? 0}</div>
        </div>
        <div className="stat">
          <div className="stat-label">stake in motion</div>
          <div className="stat-value">{stats ? weiToGen(stats.totalStakeInMotionWei) : "0"} GEN</div>
        </div>
        <div className="stat">
          <div className="stat-label">protocol fees</div>
          <div className="stat-value amber">{stats ? weiToGen(stats.totalProtocolFeesWei) : "0"} GEN</div>
        </div>
        <div className="stat">
          <div className="stat-label">bounty paid</div>
          <div className="stat-value">{bountyStats ? weiToGen(bountyStats.totalBountiesPaidWei) : "0"} GEN</div>
        </div>
        <div className="stat">
          <div className="stat-label">disputes live</div>
          <div className="stat-value amber">{disputeBoard.filter((d) => !d.resolved).length}</div>
        </div>
        <div className="stat">
          <div className="stat-label">predictors</div>
          <div className="stat-value">{holdersOverview?.predictorCount ?? 0}</div>
        </div>
        <div className="stat">
          <div className="stat-label">avg reputation</div>
          <div className="stat-value">{holdersOverview?.avgReputation ?? 0}</div>
        </div>
        <div className="stat">
          <div className="stat-label">maintained / stale</div>
          <div className="stat-value">
            <span className="green">{counts?.maintainedCount ?? 0}</span> /{" "}
            <span className="amber">{counts?.staleCount ?? 0}</span>
          </div>
        </div>
      </div>

      {/* SHELL */}
      <div className="shell">
        {/* LEFT COLUMN */}
        <div className="col">
          <div className="tabs">
            <button className={`tab ${leftTab === "index" ? "active" : ""}`} onClick={() => setLeftTab("index")}>
              INDEX
            </button>
            <button className={`tab ${leftTab === "disputes" ? "active" : ""}`} onClick={() => setLeftTab("disputes")}>
              DISPUTES
            </button>
            <button className={`tab ${leftTab === "bounty" ? "active" : ""}`} onClick={() => setLeftTab("bounty")}>
              BOUNTY
            </button>
          </div>

          {leftTab === "index" && (
            <div className="panel">
              <div className="panel-head">
                MARKET INDEX <span className="count">{markets.length} mkt</span>
              </div>
              {markets.length === 0 && <div className="empty">no markets yet</div>}
              {markets.map((m) => {
                const book = books[m.marketId];
                const prob = book?.buckets?.[0]?.impliedYesProbBps ?? 0;
                return (
                  <button
                    key={m.marketId}
                    className={`mkt-row ${selectedId === m.marketId ? "active" : ""}`}
                    onClick={() => setSelectedId(m.marketId)}
                  >
                    <div className="mkt-row-top">
                      <span className="mkt-id">MKT/{m.marketId}</span>
                      <span className={`pill ${statusPillClass(m.status)}`}>{statusLabel(m.status)}</span>
                    </div>
                    <div className="mkt-repo">{m.repoUrl.replace("https://github.com/", "")}</div>
                    <div className="mkt-row-bottom">
                      <span className={`prob ${prob >= 5000 ? "up" : "down"}`}>{bpsToPct(prob)}% YES</span>
                      <span className="dim">{weiToGen(m.totalStakeWei)} GEN</span>
                      {m.disputeOpen && <span className="pill pill-disputed">DSP</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {leftTab === "disputes" && (
            <div className="panel">
              <div className="panel-head">
                DISPUTE BOARD <span className="count">{disputeBoard.length}</span>
              </div>
              <div className="panel-body">
                {disputeBoard.length === 0 && <div className="empty">no markets under dispute</div>}
                {disputeBoard.map((d) => (
                  <div className="item" key={d.disputeId}>
                    <div className="mkt-row-top">
                      <span className="mkt-id">
                        DSP/{d.disputeId} ? MKT/{d.marketId}
                      </span>
                      <span
                        className={`pill ${d.resolved ? (d.succeeded ? "pill-overturned" : "pill-resolved") : "pill-disputed"}`}
                      >
                        {d.resolved ? (d.succeeded ? "OVERTURNED" : "REJECTED") : "RE-ORACLING"}
                      </span>
                    </div>
                    <div className="kv">
                      <span className="k">bond</span>
                      <span className="v amber">{weiToGen(d.bondWei)} GEN</span>
                    </div>
                    <div className="kv">
                      <span className="k">opened epoch</span>
                      <span className="v">{d.openedEpoch}</span>
                    </div>
                    <div className="tiny">{d.rationale}</div>
                    <div className="row-actions">
                      <button className="btn sm" onClick={() => setSelectedId(d.marketId)}>
                        OPEN MARKET ?
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {leftTab === "bounty" && (
            <div className="panel">
              <div className="panel-head">
                BOUNTY ROSTER <span className="count">MKT/{selectedId ?? "—"}</span>
              </div>
              <div className="panel-body">
                {bountyStats && (
                  <>
                    <div className="kv">
                      <span className="k">total paid</span>
                      <span className="v green">{weiToGen(bountyStats.totalBountiesPaidWei)} GEN</span>
                    </div>
                    <div className="kv">
                      <span className="k">pool remaining (net)</span>
                      <span className="v">{weiToGen(bountyStats.totalMarketBountyRemainingWei)} GEN</span>
                    </div>
                    <div className="kv">
                      <span className="k">dispute bounty</span>
                      <span className="v amber">{weiToGen(bountyStats.totalDisputeBountyWei)} GEN</span>
                    </div>
                  </>
                )}
                <div className="ascii-divider">+---- GRANTS · MKT/{selectedId ?? "—"} ----+</div>
                {marketBounties.length === 0 && <div className="empty">no grants for this market</div>}
                {marketBounties.map((b) => (
                  <div className="item" key={b.bountyId}>
                    <div className="kv">
                      <span className="k">BNT/{b.bountyId}</span>
                      <span className="v green">{weiToGen(b.amountWei)} GEN</span>
                    </div>
                    <div className="tiny">
                      epoch {b.grantedEpoch} · {b.proof}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* MAIN COLUMN — TRADING SCREEN */}
        <div className="col col-main">
          {!selectedMarket || !selectedBook ? (
            <div className="empty" style={{ padding: 40 }}>
              select a market from the index — or submit a repo to open one
            </div>
          ) : (
            <>
              <div className="trade-head">
                <div className="ascii-divider">{`+---- MARKET ${selectedMarket.marketId} ${"-".repeat(
                  Math.max(4, 30 - String(selectedMarket.marketId).length)
                )}+`}</div>
                <h2>{selectedMarket.repoUrl}</h2>
                <div className="trade-meta">
                  <span className={`pill ${statusPillClass(selectedMarket.status)}`}>
                    {statusLabel(selectedMarket.status)}
                  </span>
                  <span>
                    verdict <b>{selectedMarket.verdict || "—"}</b>
                  </span>
                  <span>
                    commits90d <b>{selectedMarket.verifiedCommits90d}</b>
                  </span>
                  <span>
                    stake <b>{weiToGen(selectedMarket.totalStakeWei)} GEN</b>
                  </span>
                  <span>
                    oracle <b>{shortAddr(selectedMarket.oracle)}</b>
                  </span>
                  <span>
                    bounty pool <b>{weiToGen(selectedMarket.bountyPoolRemainingWei)} GEN</b>
                  </span>
                </div>
                {selectedMarket.rationale && (
                  <div className="tiny" style={{ marginTop: 6 }}>
                    oracle: {selectedMarket.rationale}
                  </div>
                )}
              </div>

              <div className="panel">
                <div className="panel-head">
                  TRADING SCREEN <span className="count">{selectedBook.buckets.length} buckets · get_market_book</span>
                </div>
                {selectedBook.buckets.map((b) => (
                  <BucketRow
                    key={b.bucketId}
                    bucket={b}
                    account={account}
                    marketTradeable={tradeable}
                    onBuy={doBuy}
                    busy={busy}
                    portfolioPositionId={posByBucket[b.bucketId]}
                    bucketSettled={settled}
                  />
                ))}
              </div>

              <WhatIfSimulator marketId={selectedMarket.marketId} maxThreshold={maxThreshold} />

              {/* AMM RESERVES — get_market_amm_state */}
              {selectedAmmState && (
                <div className="panel">
                  <div className="panel-head">
                    AMM RESERVES <span className="count">get_market_amm_state · X {weiToGen(selectedAmmState.totalXWei)} GEN</span>
                  </div>
                  <div className="panel-body">
                    {selectedAmmState.buckets.map((b) => (
                      <div className="kv" key={b.bucketId}>
                        <span className="k">
                          ={b.thresholdN} <span className="dim">{b.labelTag}</span>
                        </span>
                        <span className="v">
                          x {weiToGen(b.ammXWei)} · y {Number(b.ammYShares).toLocaleString()} · mp{" "}
                          {Number(b.ammMarginalPriceWeiPerShare).toLocaleString()} · {b.buyerCount} hldrs
                        </span>
                      </div>
                    ))}
                    {selectedAmmState.buckets.length === 0 && <div className="empty">no buckets</div>}
                  </div>
                </div>
              )}

              {/* PAYOUTS TABLE — get_market_payouts_table */}
              <div className="panel">
                <div className="panel-head">
                  PAYOUTS TABLE <span className="count">get_market_payouts_table · {selectedPayouts.length} buckets</span>
                </div>
                <div className="panel-body">
                  {selectedPayouts.length === 0 && <div className="empty">no payout data</div>}
                  {selectedPayouts.map((bk) => (
                    <div className="item" key={bk.bucketId}>
                      <div className="mkt-row-top">
                        <span className="mkt-id">
                          BKT/{bk.bucketId} · ={bk.thresholdN}/{bk.windowEpochs}ep
                        </span>
                        <span className={`pill ${bk.won ? "pill-won" : "pill-lost"}`}>{bk.won ? "WON" : "LOST"}</span>
                      </div>
                      <div className="kv">
                        <span className="k">payout pool</span>
                        <span className="v green">{weiToGen(bk.payoutPoolWei)} GEN</span>
                      </div>
                      {bk.holders.length === 0 && <div className="tiny dim">no holders</div>}
                      {bk.holders.map((h) => (
                        <div className="kv" key={h.positionId}>
                          <span className="k">
                            {shortAddr(h.holder)} · {Number(h.shares).toLocaleString()} sh
                            {h.claimed ? " · claimed" : ""}
                          </span>
                          <span className="v">{weiToGen(h.expectedPayoutWei)} GEN</span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </div>

              {/* BUCKET HOLDERS — get_bucket_holders + list_positions_for_bucket */}
              <div className="panel">
                <div className="panel-head">
                  BUCKET HOLDERS <span className="count">get_bucket_holders · list_positions_for_bucket</span>
                </div>
                <div className="panel-body">
                  {bucketHolders.every((r) => r.holders.length === 0) && (
                    <div className="empty">no holders in any bucket yet</div>
                  )}
                  {bucketHolders.map((row) => (
                    <div className="item" key={row.bucketId}>
                      <div className="mkt-row-top">
                        <span className="mkt-id">
                          BKT/{row.bucketId} <span className="dim">{row.labelTag}</span>
                        </span>
                        <span className="count">{row.posIds.length} pos</span>
                      </div>
                      {row.holders.map((h) => (
                        <div className="kv" key={h.positionId}>
                          <span className="k">
                            {shortAddr(h.holder)} · {h.purchases}× buys
                          </span>
                          <span className="v">
                            {Number(h.shares).toLocaleString()} sh · in {weiToGen(h.weiIn)} GEN
                          </span>
                        </div>
                      ))}
                      {row.holders.length === 0 && <div className="tiny dim">empty bucket</div>}
                    </div>
                  ))}
                </div>
              </div>

              {/* REPO HISTORY — get_repo_market_history */}
              {selectedRepoHistory && selectedRepoHistory.exists && (
                <div className="panel">
                  <div className="panel-head">
                    REPO HISTORY <span className="count">get_repo_market_history</span>
                  </div>
                  <div className="panel-body">
                    <div className="kv">
                      <span className="k">verdict</span>
                      <span className="v">{selectedRepoHistory.verdict || "—"}</span>
                    </div>
                    <div className="kv">
                      <span className="k">verified commits 90d</span>
                      <span className="v">{selectedRepoHistory.verifiedCommits90d}</span>
                    </div>
                    <div className="kv">
                      <span className="k">resolved / settled ep</span>
                      <span className="v">
                        {selectedRepoHistory.resolvedEpoch} / {selectedRepoHistory.settledEpoch}
                      </span>
                    </div>
                    {selectedRepoHistory.rationale && (
                      <div className="tiny" style={{ marginTop: 6 }}>
                        {selectedRepoHistory.rationale}
                      </div>
                    )}
                  </div>
                </div>
              )}

              <LifecycleActions
                market={selectedMarket}
                timing={selectedTiming}
                account={account}
                busy={busy}
                onLock={doLock}
                onResolve={doResolve}
                onSettle={doSettle}
                onDispute={doDispute}
                onResolveDispute={doResolveDispute}
                onWithdrawBond={doWithdrawBond}
                activeDispute={activeDispute}
              />
            </>
          )}
        </div>

        {/* RIGHT COLUMN */}
        <div className="col col-right">
          <div className="tabs">
            <button className={`tab ${rightTab === "portfolio" ? "active" : ""}`} onClick={() => setRightTab("portfolio")}>
              PORTFOLIO
            </button>
            <button className={`tab ${rightTab === "oracle" ? "active" : ""}`} onClick={() => setRightTab("oracle")}>
              ORACLE
            </button>
            <button className={`tab ${rightTab === "board" ? "active" : ""}`} onClick={() => setRightTab("board")}>
              LEADERS
            </button>
          </div>

          {rightTab === "portfolio" && (
            <div className="panel">
              <div className="panel-head">
                PORTFOLIO <span className="count">{portfolio?.positionCount ?? 0} pos</span>
              </div>
              <div className="panel-body">
                {!account && <div className="empty">connect wallet</div>}
                {account && portfolio && (
                  <>
                    <div className="kv">
                      <span className="k">total wei in</span>
                      <span className="v">{weiToGen(portfolio.totalWeiIn)} GEN</span>
                    </div>
                    <div className="kv">
                      <span className="k">claimed</span>
                      <span className="v green">{weiToGen(portfolio.totalClaimedWei)} GEN</span>
                    </div>
                    <div className="kv">
                      <span className="k">win / lose</span>
                      <span className="v">
                        <span className="up">{portfolio.winningPositionCount}</span> /{" "}
                        <span className="down">{portfolio.losingPositionCount}</span>
                      </span>
                    </div>
                    <div className="kv">
                      <span className="k">unclaimed</span>
                      <span className="v amber">{portfolio.unclaimedCount}</span>
                    </div>
                    {/* listBountiesOf — bounty grants to this wallet */}
                    <div className="kv">
                      <span className="k">bounty grants</span>
                      <span className="v green">{holderBountyIds.length}</span>
                    </div>
                    {/* getHolderMarketPosition — position in the selected market */}
                    {holderMarketPos && holderMarketPos.positionCount > 0 && (
                      <>
                        <div className="ascii-divider">+---- MKT/{holderMarketPos.marketId} STAKE ----+</div>
                        <div className="kv">
                          <span className="k">shares held here</span>
                          <span className="v">{Number(holderMarketPos.totalSharesHeld).toLocaleString()}</span>
                        </div>
                        <div className="kv">
                          <span className="k">wei in here</span>
                          <span className="v">{weiToGen(holderMarketPos.totalWeiIn)} GEN</span>
                        </div>
                        {holderMarketPos.positions.map((p) => (
                          <div className="kv" key={p.positionId}>
                            <span className="k">
                              POS/{p.positionId} · BKT/{p.bucketId}
                            </span>
                            <span className="v">
                              {Number(p.shares).toLocaleString()} sh{p.claimed ? " · claimed" : ""}
                            </span>
                          </div>
                        ))}
                      </>
                    )}
                    <div className="ascii-divider">+---- POSITIONS ----+</div>
                    {portfolio.positions.length === 0 && <div className="empty">no positions</div>}
                    {portfolio.positions.map((p) => {
                      const claimable = p.bucketWon && !p.claimed && p.marketStatus === 4;
                      return (
                        <div
                          className={`item ${claimable ? "unclaimed" : ""}`}
                          key={p.positionId}
                          style={claimable ? { paddingLeft: 8 } : undefined}
                        >
                          <div className="mkt-row-top">
                            <span className="mkt-id">POS/{p.positionId}</span>
                            <span
                              className={`pill ${
                                p.bucketWon ? "pill-won" : p.marketStatus === 4 ? "pill-lost" : "pill-locked"
                              }`}
                            >
                              {p.bucketWon ? "WON" : p.marketStatus === 4 ? "LOST" : "OPEN"}
                            </span>
                          </div>
                          <div className="tiny">
                            MKT/{p.marketId} · BKT/{p.bucketId} · {Number(p.shares).toLocaleString()} sh · in{" "}
                            {weiToGen(p.weiIn)}
                          </div>
                          {claimable && (
                            <div className="row-actions">
                              <button className="btn sm block" disabled={busy} onClick={() => doClaim(p.positionId)}>
                                CLAIM NOW ?
                              </button>
                            </div>
                          )}
                          {p.claimed && Number(p.claimedWei) > 0 && (
                            <div className="tiny up">claimed {weiToGen(p.claimedWei)} GEN</div>
                          )}
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
            </div>
          )}

          {rightTab === "oracle" && (
            <div className="panel">
              <div className="panel-head">
                ORACLE HISTORY <span className="count">{shortAddr(account ?? "")}</span>
              </div>
              <div className="panel-body">
                {!account && <div className="empty">connect wallet</div>}
                {account && oracleHistory && (
                  <>
                    <div className="kv">
                      <span className="k">markets resolved</span>
                      <span className="v">{oracleHistory.marketsResolved}</span>
                    </div>
                    <div className="kv">
                      <span className="k">success rate</span>
                      <span className="v green">{bpsToPct(oracleHistory.successRateBps)}%</span>
                    </div>
                    <div className="kv">
                      <span className="k">overturned</span>
                      <span className="v red">{oracleHistory.overturned}</span>
                    </div>
                    <div className="ascii-divider">+---- RESOLVES ----+</div>
                    {oracleHistory.history.length === 0 && <div className="empty">no resolutions by this wallet</div>}
                    {oracleHistory.history.map((h) => (
                      <div className="item" key={h.marketId}>
                        <div className="mkt-row-top">
                          <span className="mkt-id">MKT/{h.marketId}</span>
                          <span className={`pill ${h.overturned ? "pill-overturned" : "pill-resolved"}`}>{h.verdict}</span>
                        </div>
                        <div className="tiny">
                          {h.verifiedCommits90d} commits · resolved ep {h.resolvedEpoch}
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>
          )}

          {rightTab === "board" && (
            <div className="panel">
              <div className="panel-head">
                LEADERBOARD <span className="count">top {leaderboard.length}</span>
              </div>
              <div className="panel-body">
                {leaderboard.length === 0 && <div className="empty">no predictors yet</div>}
                {leaderboard.map((e, i) => (
                  <div className="item" key={e.address}>
                    <div className="mkt-row-top">
                      <span className="mkt-id">
                        #{i + 1} {shortAddr(e.address)}
                      </span>
                      <span className="prob up">{e.reputationScore}</span>
                    </div>
                    <div className="tiny">
                      <span className="up">{e.winningPositions}W</span> / <span className="down">{e.losingPositions}L</span>{" "}
                      · {e.successfulChallenges} chal · out {weiToGen(e.totalWeiOut)} GEN
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* DRAWERS */}
      {showSubmit && <SubmitDrawer onClose={() => setShowSubmit(false)} onSubmit={doSubmit} busy={busy} />}
      {showAdmin && isAdmin && (
        <AdminDrawer
          onClose={() => setShowAdmin(false)}
          busy={busy}
          stats={stats}
          markets={markets}
          onAdvance={doAdvance}
          onSetAdmin={doSetAdmin}
          onWithdrawFees={doWithdrawFees}
          onGrantBounty={doGrantBounty}
        />
      )}

      {/* TOAST */}
      {toast && (
        <div className={`toast ${toast.kind === "err" ? "err" : toast.kind === "busy" ? "busy" : ""}`}>{toast.msg}</div>
      )}
    </>
  );
}
