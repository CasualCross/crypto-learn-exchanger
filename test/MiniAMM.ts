import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";
import { getAddress, parseEther } from "viem";

const DEAD_ADDRESS = getAddress("0x000000000000000000000000000000000000dEaD");
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

describe("MiniAMM", async () => {
  async function deployFixture() {
    const { viem } = await hre.network.create();
    const [owner, alice, bob] = await viem.getWalletClients();

    const initialSupply = parseEther("1000000");
    const tokenA = await viem.deployContract("TestERC20", [
      "Token A",
      "TKA",
      initialSupply,
    ]);
    const tokenB = await viem.deployContract("TestERC20", [
      "Token B",
      "TKB",
      initialSupply,
    ]);
    const amm = await viem.deployContract("MiniAMM", [
      tokenA.address,
      tokenB.address,
    ]);

    // Fund alice and bob
    await tokenA.write.transfer([alice.account.address, parseEther("100000")]);
    await tokenB.write.transfer([alice.account.address, parseEther("100000")]);
    await tokenA.write.transfer([bob.account.address, parseEther("100000")]);
    await tokenB.write.transfer([bob.account.address, parseEther("100000")]);

    // Approve AMM from owner, alice, bob
    for (const wallet of [owner, alice, bob]) {
      await tokenA.write.approve([amm.address, parseEther("1000000")], {
        account: wallet.account,
      });
      await tokenB.write.approve([amm.address, parseEther("1000000")], {
        account: wallet.account,
      });
    }

    return { viem, owner, alice, bob, tokenA, tokenB, amm };
  }

  it("1. Constructor initializes pair metadata and rejects invalid token pairs", async () => {
    const { viem, tokenA, tokenB, amm } = await deployFixture();

    assert.equal(await amm.read.name(), "MiniAMM LP");
    assert.equal(await amm.read.symbol(), "MLP");
    assert.equal(getAddress(await amm.read.tokenA()), getAddress(tokenA.address));
    assert.equal(getAddress(await amm.read.tokenB()), getAddress(tokenB.address));
    assert.equal(await amm.read.MINIMUM_LIQUIDITY(), 1000n);

    await viem.assertions.revertWith(
      viem.deployContract("MiniAMM", [ZERO_ADDRESS, tokenB.address]),
      "zero token",
    );
    await viem.assertions.revertWith(
      viem.deployContract("MiniAMM", [tokenA.address, tokenA.address]),
      "identical tokens",
    );
  });

  it("2. quote computes proportional token amounts and reverts on zero inputs", async () => {
    const { viem, amm } = await deployFixture();

    assert.equal(await amm.read.quote([100n, 1000n, 4000n]), 400n);
    assert.equal(await amm.read.quote([333n, 1000n, 2000n]), 666n);

    await viem.assertions.revertWith(
      amm.read.quote([0n, 1000n, 1000n]),
      "zero amount",
    );
    await viem.assertions.revertWith(
      amm.read.quote([100n, 0n, 1000n]),
      "zero reserve",
    );
    await viem.assertions.revertWith(
      amm.read.quote([100n, 1000n, 0n]),
      "zero reserve",
    );
  });

  it("3. getAmountOut matches hand-calculated values with 0.3% fee", async () => {
    const { viem, amm } = await deployFixture();

    // Hand-calculated examples from specification:
    // (100 * 997 * 1000) / (1000 * 1000 + 100 * 997) = 99_700_000 / 1_099_700 = 90
    assert.equal(await amm.read.getAmountOut([100n, 1000n, 1000n]), 90n);

    // (100_000 * 997 * 4_000_000) / (1_000_000 * 1000 + 100_000 * 997) = 362_644
    assert.equal(
      await amm.read.getAmountOut([100_000n, 1_000_000n, 4_000_000n]),
      362_644n,
    );

    // (50_000 * 997 * 500_000) / (2_000_000 * 1000 + 50_000 * 997) = 24_925_000_000_000 / 2_049_850_000 = 12_159
    assert.equal(
      await amm.read.getAmountOut([50_000n, 2_000_000n, 500_000n]),
      12_159n,
    );

    // Tiny input rounds down to 0 without reverting
    assert.equal(await amm.read.getAmountOut([1n, 1000n, 1000n]), 0n);

    await viem.assertions.revertWith(
      amm.read.getAmountOut([0n, 1000n, 1000n]),
      "zero amount",
    );
    await viem.assertions.revertWith(
      amm.read.getAmountOut([10n, 0n, 1000n]),
      "zero reserve",
    );
  });

  it("4. getAmountIn matches hand-calculated inverse formula and validates inputs", async () => {
    const { viem, amm } = await deployFixture();

    // (1000 * 90 * 1000) / ((1000 - 90) * 997) + 1 = 90_000_000 / 907_270 + 1 = 99 + 1 = 100
    assert.equal(await amm.read.getAmountIn([90n, 1000n, 1000n]), 100n);

    // (1_000_000 * 362_644 * 1000) / ((4_000_000 - 362_644) * 997) + 1 = 99_999 + 1 = 100_000
    assert.equal(
      await amm.read.getAmountIn([362_644n, 1_000_000n, 4_000_000n]),
      100_000n,
    );

    await viem.assertions.revertWith(
      amm.read.getAmountIn([0n, 1000n, 1000n]),
      "zero amount",
    );
    await viem.assertions.revertWith(
      amm.read.getAmountIn([1000n, 1000n, 1000n]),
      "insufficient liquidity",
    );
    await viem.assertions.revertWith(
      amm.read.getAmountIn([1001n, 1000n, 1000n]),
      "insufficient liquidity",
    );
  });

  it("5. First deposit locks MINIMUM_LIQUIDITY at DEAD and mints remaining LP shares", async () => {
    const { viem, alice, amm } = await deployFixture();

    const tx = amm.write.addLiquidity([1_000_000n, 4_000_000n, 0n], {
      account: alice.account,
    });

    await viem.assertions.emitWithArgs(tx, amm, "LiquidityAdded", [
      getAddress(alice.account.address),
      1_000_000n,
      4_000_000n,
      1_999_000n,
    ]);

    assert.equal(await amm.read.balanceOf([DEAD_ADDRESS]), 1000n);
    assert.equal(
      await amm.read.balanceOf([alice.account.address]),
      1_999_000n,
    );
    assert.equal(await amm.read.totalSupply(), 2_000_000n);
    assert.equal(await amm.read.reserveA(), 1_000_000n);
    assert.equal(await amm.read.reserveB(), 4_000_000n);
  });

  it("6. First deposit reverts when initial liquidity is <= MINIMUM_LIQUIDITY or below minShares", async () => {
    const { viem, alice, amm } = await deployFixture();

    await viem.assertions.revertWith(
      amm.write.addLiquidity([1000n, 1000n, 0n], { account: alice.account }),
      "insufficient initial liquidity",
    );
    await viem.assertions.revertWith(
      amm.write.addLiquidity([0n, 5000n, 0n], { account: alice.account }),
      "zero amount",
    );
    await viem.assertions.revertWith(
      amm.write.addLiquidity([10_000n, 10_000n, 9001n], {
        account: alice.account,
      }),
      "insufficient shares",
    );
  });

  it("7. Subsequent proportional deposit mints exact proportional shares", async () => {
    const { alice, bob, amm } = await deployFixture();

    await amm.write.addLiquidity([1_000_000n, 4_000_000n, 0n], {
      account: alice.account,
    });

    await amm.write.addLiquidity([500_000n, 2_000_000n, 0n], {
      account: bob.account,
    });

    assert.equal(await amm.read.balanceOf([bob.account.address]), 1_000_000n);
    assert.equal(await amm.read.reserveA(), 1_500_000n);
    assert.equal(await amm.read.reserveB(), 6_000_000n);
  });

  it("8. Unbalanced deposit only pulls optimal ratio amounts and leaves excess in caller wallet", async () => {
    const { alice, bob, tokenA, tokenB, amm } = await deployFixture();

    await amm.write.addLiquidity([1_000_000n, 4_000_000n, 0n], {
      account: alice.account,
    });

    // Case 1: excess tokenB (optimalB = 500_000 * 4 = 2_000_000 < 3_000_000 desired)
    const bobABefore = await tokenA.read.balanceOf([bob.account.address]);
    const bobBBefore = await tokenB.read.balanceOf([bob.account.address]);

    await amm.write.addLiquidity([500_000n, 3_000_000n, 0n], {
      account: bob.account,
    });

    assert.equal(
      bobABefore - (await tokenA.read.balanceOf([bob.account.address])),
      500_000n,
    );
    assert.equal(
      bobBBefore - (await tokenB.read.balanceOf([bob.account.address])),
      2_000_000n,
    );

    // Case 2: excess tokenA (optimalB > amountBDesired -> falls back to optimalA = 250_000)
    const bobABefore2 = await tokenA.read.balanceOf([bob.account.address]);
    const bobBBefore2 = await tokenB.read.balanceOf([bob.account.address]);

    await amm.write.addLiquidity([500_000n, 1_000_000n, 0n], {
      account: bob.account,
    });

    assert.equal(
      bobABefore2 - (await tokenA.read.balanceOf([bob.account.address])),
      250_000n,
    );
    assert.equal(
      bobBBefore2 - (await tokenB.read.balanceOf([bob.account.address])),
      1_000_000n,
    );
  });

  it("9. addLiquidity reverts cleanly without approval and leaves state unchanged", async () => {
    const { viem, tokenA, amm } = await deployFixture();
    const [, , , unapproved] = await viem.getWalletClients();

    await viem.assertions.revertWithCustomError(
      amm.write.addLiquidity([10_000n, 10_000n, 0n], {
        account: unapproved.account,
      }),
      tokenA,
      "ERC20InsufficientAllowance",
    );

    assert.equal(await amm.read.totalSupply(), 0n);
    assert.equal(await amm.read.reserveA(), 0n);
    assert.equal(await amm.read.reserveB(), 0n);
  });

  it("10. removeLiquidity burns shares, returns tokens, and keeps DEAD shares locked for last LP", async () => {
    const { viem, alice, tokenA, tokenB, amm } = await deployFixture();

    await amm.write.addLiquidity([1_000_000n, 4_000_000n, 0n], {
      account: alice.account,
    });

    const aliceShares = await amm.read.balanceOf([alice.account.address]);
    assert.equal(aliceShares, 1_999_000n);

    const aBefore = await tokenA.read.balanceOf([alice.account.address]);
    const bBefore = await tokenB.read.balanceOf([alice.account.address]);

    const tx = amm.write.removeLiquidity([aliceShares, 0n, 0n], {
      account: alice.account,
    });

    // expected: 1_999_000 * 1_000_000 / 2_000_000 = 999_500, and 1_999_000 * 4_000_000 / 2_000_000 = 3_998_000
    await viem.assertions.emitWithArgs(tx, amm, "LiquidityRemoved", [
      getAddress(alice.account.address),
      999_500n,
      3_998_000n,
      1_999_000n,
    ]);

    assert.equal(
      (await tokenA.read.balanceOf([alice.account.address])) - aBefore,
      999_500n,
    );
    assert.equal(
      (await tokenB.read.balanceOf([alice.account.address])) - bBefore,
      3_998_000n,
    );
    assert.equal(await amm.read.balanceOf([alice.account.address]), 0n);
    assert.equal(await amm.read.balanceOf([DEAD_ADDRESS]), 1000n);
    assert.equal(await amm.read.totalSupply(), 1000n);
    assert.equal(await amm.read.reserveA(), 500n);
    assert.equal(await amm.read.reserveB(), 2000n);
  });

  it("11. removeLiquidity enforces slippage limits and non-zero inputs", async () => {
    const { viem, alice, amm } = await deployFixture();

    await amm.write.addLiquidity([1_000_000n, 4_000_000n, 0n], {
      account: alice.account,
    });

    await viem.assertions.revertWith(
      amm.write.removeLiquidity([0n, 0n, 0n], { account: alice.account }),
      "zero shares",
    );
    await viem.assertions.revertWith(
      amm.write.removeLiquidity([1000n, 600n, 0n], { account: alice.account }),
      "slippage",
    );
    await viem.assertions.revertWith(
      amm.write.removeLiquidity([1000n, 0n, 3000n], { account: alice.account }),
      "slippage",
    );
  });

  it("12. swap works in both directions (A->B and B->A) and respects custom recipient `to`", async () => {
    const { viem, owner, alice, bob, tokenA, tokenB, amm } =
      await deployFixture();

    await amm.write.addLiquidity([1_000_000n, 4_000_000n, 0n], {
      account: alice.account,
    });

    // Bob swaps 100_000 A -> B, sending output to owner
    const ownerBBefore = await tokenB.read.balanceOf([owner.account.address]);
    const swap1 = amm.write.swap(
      [tokenA.address, 100_000n, 362_644n, owner.account.address],
      { account: bob.account },
    );

    await viem.assertions.emitWithArgs(swap1, amm, "Swap", [
      getAddress(bob.account.address),
      getAddress(tokenA.address),
      100_000n,
      362_644n,
      getAddress(owner.account.address),
    ]);

    assert.equal(
      (await tokenB.read.balanceOf([owner.account.address])) - ownerBBefore,
      362_644n,
    );
    assert.equal(await amm.read.reserveA(), 1_100_000n);
    assert.equal(await amm.read.reserveB(), 3_637_356n);

    // Reverse swap: Bob swaps 362_644 B -> A
    const expectedOutA = await amm.read.getAmountOut([
      362_644n,
      3_637_356n,
      1_100_000n,
    ]);
    const bobABefore = await tokenA.read.balanceOf([bob.account.address]);

    await amm.write.swap(
      [tokenB.address, 362_644n, expectedOutA, bob.account.address],
      { account: bob.account },
    );

    assert.equal(
      (await tokenA.read.balanceOf([bob.account.address])) - bobABefore,
      expectedOutA,
    );
    // Due to 0.3% fee paid both ways, Bob receives strictly less A than 100_000
    assert.ok(expectedOutA < 100_000n);
  });

  it("13. swap reverts on slippage, invalid token, zero recipient, and empty pool", async () => {
    const { viem, alice, bob, tokenA, tokenB, amm } = await deployFixture();

    await viem.assertions.revertWith(
      amm.write.swap([tokenA.address, 100n, 0n, bob.account.address], {
        account: bob.account,
      }),
      "empty pool",
    );

    await amm.write.addLiquidity([1_000_000n, 4_000_000n, 0n], {
      account: alice.account,
    });

    await viem.assertions.revertWith(
      amm.write.swap([amm.address, 100n, 0n, bob.account.address], {
        account: bob.account,
      }),
      "invalid token",
    );
    await viem.assertions.revertWith(
      amm.write.swap([tokenA.address, 100n, 0n, ZERO_ADDRESS], {
        account: bob.account,
      }),
      "zero recipient",
    );
    await viem.assertions.revertWith(
      amm.write.swap([tokenA.address, 100_000n, 362_645n, bob.account.address], {
        account: bob.account,
      }),
      "insufficient output",
    );
    await viem.assertions.revertWith(
      amm.write.swap([tokenB.address, 1n, 0n, bob.account.address], {
        account: bob.account,
      }),
      "insufficient output",
    );
  });

  it("14. Direct token donations do not move price; skim and sync handle excess balances", async () => {
    const { owner, alice, bob, tokenA, tokenB, amm } = await deployFixture();

    await amm.write.addLiquidity([1_000_000n, 1_000_000n, 0n], {
      account: alice.account,
    });

    // Someone donates 500_000 tokenA straight to the pool
    await tokenA.write.transfer([amm.address, 500_000n], {
      account: owner.account,
    });

    // Internal reserveA is unchanged, so quote/swap price does not move
    assert.equal(await amm.read.reserveA(), 1_000_000n);
    assert.equal(
      await amm.read.getAmountOut([1000n, await amm.read.reserveA(), await amm.read.reserveB()]),
      996n,
    );

    // skim sends excess to bob without touching reserves
    const bobABefore = await tokenA.read.balanceOf([bob.account.address]);
    await amm.write.skim([bob.account.address], { account: bob.account });
    assert.equal(
      (await tokenA.read.balanceOf([bob.account.address])) - bobABefore,
      500_000n,
    );
    assert.equal(await amm.read.reserveA(), 1_000_000n);

    // Donate again and call sync() to absorb into reserves
    await tokenB.write.transfer([amm.address, 250_000n], {
      account: owner.account,
    });
    await amm.write.sync({ account: bob.account });
    assert.equal(await amm.read.reserveB(), 1_250_000n);
  });

  it("15. Reentrancy attack via callback token during swap is blocked", async () => {
    const { viem, alice, bob } = await hre.network.create().then(async (net) => {
      const [ownerWallet, aliceWallet, bobWallet] =
        await net.viem.getWalletClients();
      return {
        viem: net.viem,
        owner: ownerWallet,
        alice: aliceWallet,
        bob: bobWallet,
      };
    });

    const normalToken = await viem.deployContract("TestERC20", [
      "Normal",
      "NRM",
      parseEther("100000"),
    ]);
    const evilToken = await viem.deployContract("ReentrantToken", [
      "Evil",
      "EVL",
      parseEther("100000"),
    ]);
    const pool = await viem.deployContract("MiniAMM", [
      normalToken.address,
      evilToken.address,
    ]);

    // Seed pool from alice
    await normalToken.write.transfer([alice.account.address, 100_000n]);
    await evilToken.write.transfer([alice.account.address, 100_000n]);
    await normalToken.write.approve([pool.address, 100_000n], {
      account: alice.account,
    });
    await evilToken.write.approve([pool.address, 100_000n], {
      account: alice.account,
    });
    await pool.write.addLiquidity([100_000n, 100_000n, 0n], {
      account: alice.account,
    });

    // Give evilToken contract balance of normalToken so its reentrant swap would succeed if unprotected
    await normalToken.write.transfer([evilToken.address, 10_000n]);
    await evilToken.write.configureAttack([
      pool.address,
      normalToken.address,
      true,
    ]);

    // Bob swaps normalToken -> evilToken, triggering evilToken's callback during transfer out
    await normalToken.write.transfer([bob.account.address, 1000n]);
    await normalToken.write.approve([pool.address, 1000n], {
      account: bob.account,
    });
    await pool.write.swap(
      [normalToken.address, 1000n, 0n, bob.account.address],
      { account: bob.account },
    );

    assert.equal(await evilToken.read.reentrancyAttempted(), true);
    assert.equal(await evilToken.read.reentrancySucceeded(), false);
  });

  it("16. Invariant: k = reserveA * reserveB never decreases across 50 random swaps", async () => {
    const { alice, bob, tokenA, tokenB, amm } = await deployFixture();

    await amm.write.addLiquidity([10_000_000n, 25_000_000n, 0n], {
      account: alice.account,
    });

    // Deterministic LCG PRNG so the test is reproducible
    let seed = 42n;
    const nextRand = () => {
      seed = (seed * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
      return seed;
    };

    for (let i = 0; i < 50; i++) {
      const rA = await amm.read.reserveA();
      const rB = await amm.read.reserveB();
      const kBefore = rA * rB;

      const swapAtoB = nextRand() % 2n === 0n;
      const amountIn = 500n + (nextRand() % 500_000n);
      const tokenIn = swapAtoB ? tokenA.address : tokenB.address;

      await amm.write.swap([tokenIn, amountIn, 0n, bob.account.address], {
        account: bob.account,
      });

      const rAAfter = await amm.read.reserveA();
      const rBAfter = await amm.read.reserveB();
      const kAfter = rAAfter * rBAfter;

      assert.ok(
        kAfter >= kBefore,
        `Invariant violated at step ${i}: kAfter (${kAfter}) < kBefore (${kBefore})`,
      );
    }
  });

  it("17. Fuzz property: getAmountOut(x, rIn, rOut) < rOut for arbitrary inputs and matches inverse", async () => {
    const { amm } = await deployFixture();

    const reserves: Array<[bigint, bigint]> = [
      [1000n, 1000n],
      [1_000_000n, 4_000_000n],
      [parseEther("10"), parseEther("500")],
      [parseEther("1000000"), parseEther("1")],
    ];
    const inputs = [
      1n,
      99n,
      1000n,
      999_999n,
      parseEther("1"),
      parseEther("1000"),
      parseEther("1000000000"),
      10n ** 30n,
    ];

    for (const [rIn, rOut] of reserves) {
      for (const x of inputs) {
        const out = await amm.read.getAmountOut([x, rIn, rOut]);
        assert.ok(
          out < rOut,
          `getAmountOut(${x}, ${rIn}, ${rOut}) = ${out} must be < ${rOut}`,
        );

        if (out > 0n) {
          const requiredIn = await amm.read.getAmountIn([out, rIn, rOut]);
          assert.ok(
            requiredIn <= x,
            `getAmountIn(${out}) = ${requiredIn} exceeded original x = ${x}`,
          );
          const roundTripOut = await amm.read.getAmountOut([
            requiredIn,
            rIn,
            rOut,
          ]);
          assert.ok(roundTripOut >= out);
        }
      }
    }
  });
});
