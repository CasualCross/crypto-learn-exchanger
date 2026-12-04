# MiniAMM — Constant-Product Decentralized Exchange

A minimal Uniswap V2–style Automated Market Maker (AMM)

## Derivation of `getAmountOut` from $x \cdot y = k$

Let $x = \text{reserveIn}$, $y = \text{reserveOut}$, $\Delta x = \text{amountIn}$, and $\Delta y = \text{amountOut}$.
A $0.3\%$ swap fee is retained in the pool, so only $99.7\%$ of the input ($\Delta x_{\text{eff}} = \frac{997}{1000}\Delta x$) contributes to moving along the constant-product curve:

$$
\begin{aligned}
(x + \Delta x_{\text{eff}})(y - \Delta y) &= x \cdot y \\
y - \Delta y &= \frac{x \cdot y}{x + \Delta x_{\text{eff}}} \\
\Delta y &= y - \frac{x \cdot y}{x + \Delta x_{\text{eff}}} = \frac{y \cdot \Delta x_{\text{eff}}}{x + \Delta x_{\text{eff}}} \\
\Delta y &= \frac{y \cdot (\Delta x \cdot 997)}{x \cdot 1000 + \Delta x \cdot 997}
\end{aligned}
$$

Integer division rounds $\Delta y$ **down** in favor of the pool, ensuring the invariant $k = \text{reserveA} \cdot \text{reserveB}$ never decreases.

## Security & Architecture Highlights

- **Internal Reserve Accounting**: Reserves (`reserveA`, `reserveB`) are tracked in storage rather than read via `balanceOf(address(this))`, so direct token transfers/donations cannot manipulate spot prices. `sync()` and `skim(to)` handle donated balances safely.
- **Reentrancy Protection**: State-mutating functions use OpenZeppelin's `ReentrancyGuard` (`nonReentrant`) and follow **Checks → Effects → Interactions** (reserves are updated before tokens are transferred out).
- **Minimum Liquidity Lock**: The first liquidity provider permanently locks `MINIMUM_LIQUIDITY = 1000` LP shares at `0x0000...dEaD`, mitigating share-inflation / rounding attacks.
- **Slippage Guards**: `minShares`, `minAmountA`, `minAmountB`, and `minAmountOut` protect callers against price movement while transactions are pending.

## Known Limitations

- **No Fee-on-Transfer Tokens**: `MiniAMM` assumes the pool receives the full `amountIn` / `usedA` / `usedB` passed to `safeTransferFrom`. Tokens that deduct a fee on transfer will break reserve accounting.
- **No Rebasing Tokens**: Tokens whose balances change automatically over time (`rebase`) are not supported because internal reserves will drift from actual balances unless `sync()`/`skim()` are called externally.
- **No MEV / Sandwich Protection Beyond Slippage Limits**: Like Uniswap V2, traders must set tight `minAmountOut` bounds (or submit via private RPCs) to limit sandwich attacks.

## Quickstart (Local)

```bash
npm install
npx hardhat build
npx hardhat test
```

## Deploy & Verify on Sepolia

1. Configure your encrypted Hardhat keystore secrets:
   ```bash
   npx hardhat keystore set SEPOLIA_RPC_URL
   npx hardhat keystore set SEPOLIA_PRIVATE_KEY
   npx hardhat keystore set ETHERSCAN_API_KEY
   ```
2. Compile with the production build profile:
   ```bash
   npx hardhat build --build-profile production
   ```
3. Deploy `TestERC20` (`MiniUSD`, `MiniETH`) and `MiniAMM` to Sepolia and verify automatically on Etherscan:
   ```bash
   npx hardhat ignition deploy --network sepolia --build-profile production --verify ignition/modules/MiniAMM.ts
   ```
4. If you need to verify `MiniAMM` manually afterward:
   ```bash
   npx hardhat verify --network sepolia --build-profile production <MINIAMM_ADDRESS> <TOKEN_A_ADDRESS> <TOKEN_B_ADDRESS>
   ```
