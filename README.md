# Pulsecheck

Stake-weighted prediction markets for GitHub repository activity, settled on [GenLayer](https://genlayer.com). Every repo becomes a market of commit-threshold buckets bound to an immutable UTC evidence window. Validators fetch the canonical GitHub commit SHA set in-contract, agree on its digest, and the on-chain state is the only settlement layer.

## How it works

1. Submit a repo: this opens a prediction market with several outcome buckets and fixes the GitHub evidence window. Submission carries no bond.
2. Buy shares: stake GEN into any bucket. A per-bucket constant-product AMM prices shares, so each purchase makes the next one dearer.
3. Resolve: once the resolution epoch passes, anyone can stake an oracle bond. Validators independently fetch GitHub's commits API for the stored UTC window and must agree exactly on the canonical SHA set and digest.
4. Settle: winning buckets split their pool pro rata to share-holders; losing stake is divided between the winners (70%) and a revival-bounty pool (30%) for contributors who land real commits.
5. Challenge: a whistleblower can bond a dispute against a resolution. If a re-run flips the verdict, the oracle is slashed and the challenger rewarded, and per-address predictor reputation tracks accuracy across markets.

## Architecture

```
backend/repo-revival.py   GenLayer Intelligent Contract (Python, runs on the GenVM)
frontend/                 React + Vite + TypeScript dashboard (genlayer-js)
```

The AMM curve, oracle ruling, dispute outcome, and bounty accounting are one on-chain record with no external prediction-market infrastructure, so the dashboard reads settlement straight from GenLayer state.

## Live deployment

- **Network**: GenLayer Studionet (chain id 61999)
- **Contract**: `0x130256c4EcEdbffa001db43Bc0132Ab4Ed2B02A0`
- **App**: https://poopitto.github.io/repo-revival/

## Run locally

```bash
cd frontend
npm install
npm run dev
npm run build
```

The committed `.env` holds the public Studionet config; no secrets are required. Copy `.env.example` to `.env.local` only to override.

## Environment variables

| Name | Required | Description |
|------|----------|-------------|
| `VITE_CONTRACT_ADDRESS` | yes | Deployed RepoRevival contract on Studionet |
| `VITE_CHAIN_ID` | yes | GenLayer chain id (61999) |
| `VITE_RPC_URL` | yes | Studionet JSON-RPC endpoint |

## Deploy the contract

```bash
npx genlayer deploy --contract backend/repo-revival.py
```

## Contract methods (`RepoRevival`)

| Method | Type | Description |
|--------|------|-------------|
| `submit_repo` | payable | Open a market for a repo, bind its UTC evidence window, and seed every default bucket; non-zero value is rejected. |
| `buy_shares` | payable | Buy bucket shares along the constant-product AMM curve. |
| `resolve_market` | payable | Stake an oracle bond; validators fetch canonical GitHub commit evidence and rule each bucket. |
| `dispute_resolution` | payable | Bond a challenge against a resolved market's verdict. |
| `register_predictor` | write | Register the caller as a predictor with a starting reputation. |
| `lock_market` | write | Close trading once the market's lock epoch is reached. |
| `settle_market` | write | Distribute winning pools and route losing stake to winners and the bounty pool. |
| `claim_payout` | write | Claim a winning position's pro-rata payout after settlement. |
| `grant_revival_bounty` | write | Admin grants part of a market's bounty pool against submitted proof. |
| `resolve_dispute` | write | Re-fetch the same GitHub window; slash the oracle and reward the challenger if canonical evidence flips the verdict. |
| `withdraw_oracle_bond` | write | Oracle of record reclaims its bond after settlement with no open dispute. |
| `advance_epoch` | write | Admin advances the epoch clock. |
| `set_admin` | write | Rotate the admin/keeper address. |
| `admin_withdraw_protocol_fees` | write | Admin sweeps accumulated protocol fees. |
| `quote_buy` | view | Read-only AMM quote for a prospective share purchase. |
| `get_market` | view | Core record for a single market. |
| `get_market_by_repo` | view | Resolve a market by its repo url. |
| `get_bucket` | view | Single bucket record with its AMM state. |
| `get_position` | view | Single share-position record. |
| `get_bounty` | view | Single bounty record. |
| `get_dispute` | view | Single dispute record. |
| `get_predictor_profile` | view | A predictor's reputation and trade history. |
| `list_markets` | view | All market ids. |
| `list_buckets_for_market` | view | Bucket ids belonging to a market. |
| `list_positions_for_bucket` | view | Position ids in a bucket. |
| `list_positions_of` | view | Position ids held by an address. |
| `list_bounties_for_market` | view | Bounty ids attached to a market. |
| `list_bounties_of` | view | Bounty ids credited to an address. |
| `list_disputes` | view | All dispute ids. |
| `list_predictors` | view | All registered predictor addresses. |
| `get_global_stats` | view | Admin, epoch, counters, and treasury totals. |
| `get_market_book` | view | Order-book snapshot of a market's buckets and AMM state. |
| `get_market_summary` | view | Aggregate market summary with status histograms and totals. |
| `get_holder_market_position` | view | A holder's positions aggregated across one market. |
| `get_leaderboard` | view | Top-N predictors by reputation. |
| `get_constants` | view | Contract tuning constants and the default bucket set. |
| `get_counts` | view | Compact counter string for the dashboard. |
| `get_bucket_analytics` | view | Per-bucket depth, fees, holder stats, and payouts. |
| `get_holder_portfolio` | view | Every position a holder owns across all markets. |
| `get_amm_curve_quote` | view | Sample the AMM curve at spaced wei amounts for charting. |
| `get_market_timing` | view | Epochs remaining to lock and resolution for a market. |
| `get_market_payouts_table` | view | Projected per-holder payout for each bucket if settled now. |
| `get_bucket_holders` | view | Every holder of a bucket with per-holder aggregates. |
| `get_holders_overview` | view | Network-wide predictor count, volume, and average reputation. |
| `get_repo_market_history` | view | Market and verdict history for a repo url. |
| `list_settled_markets` | view | Market ids that have reached settlement. |
| `list_open_markets` | view | Market ids currently open for trading. |
| `list_disputed_markets` | view | Market ids with an open dispute. |
| `get_bounty_stats` | view | Bounty-pool totals across all markets. |
| `predict_settle_outcome` | view | What-if: which buckets win for a hypothetical commit count. |
| `get_oracle_history` | view | An oracle's resolved markets with success and overturn rates. |
| `get_market_amm_state` | view | Compact per-bucket AMM snapshot for a bar chart. |
| `get_dispute_for_market` | view | The dispute record attached to a market, if any. |

## License

MIT
